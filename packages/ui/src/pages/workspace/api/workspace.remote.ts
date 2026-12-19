import { command, getRequestEvent, query } from '$app/server'
import * as v from 'valibot'
import { isReadable } from '#entities/agent/index.js'
import { MessageContent } from '#shared/config/message-limit.js'
import { McpServerSchema } from '#shared/lib/mcp.js'
import { agentService } from '#shared/server/agent-service.server.js'
import { applyEdit } from '../model/connect.js'
import type { AgentServiceRpc } from '#shared/api/agent-service.js'

const service = (): AgentServiceRpc => agentService()

const UNREAD_COUNTED = 100

const AgentId = v.pipe(v.string(), v.uuid())

export const workspace = query(async () => {
  const rpc = service()
  const agents = await rpc.listAgents()
  const unread = Object.fromEntries(
    await Promise.all(
      agents
        .filter((agent) => agent.kind === 'working' && isReadable(agent.status))
        .map(async (agent) => {
          try {
            const page = await rpc.notifications(agent.agentId, {
              unreadOnly: true,
              limit: UNREAD_COUNTED,
            })
            return [agent.agentId, page.notifications.length] as const
          } catch {
            return [agent.agentId, null] as const
          }
        }),
    ),
  )
  return { agents, unread, operator: getRequestEvent().locals.operator }
})

export const missingSeedProviders = query(async () => {
  const rpc = service()
  const [needed, registered, models] = await Promise.all([
    rpc.seedProviders(),
    rpc.listCredentials(),
    rpc.catalog(),
  ])
  const active = new Set(
    registered
      .filter((credential) => credential.status === 'active')
      .map((credential) => credential.provider),
  )
  const missing = needed.filter((provider) => !active.has(provider))
  // A connected provider can stand in for the preferred default. With none, the
  // empty state asks for any provider instead of naming OpenAI.
  if (missing.length === 0 || models.models.length > 0) return []
  return ['any']
})

export const createFirstAgent = command(async () => {
  await service().seed()
  void workspace().refresh()
})

export const catalog = query(async () => service().catalog())

export const agentVersions = query(AgentId, async (agentId) => {
  const { desiredVersion, appliedVersion } = await service().getAgent(agentId)
  return { desiredVersion, appliedVersion }
})

export const agentDetails = query(AgentId, async (agentId) => {
  const rpc = service()
  const config = await rpc.getConfig(agentId)
  const servers = config.settings.mcp?.length
    ? v.parse(v.array(McpServerSchema), await rpc.mcpManage({ operation: 'list' }))
    : []
  return { config, mcpServers: servers.map(({ serverId, name }) => ({ serverId, name })) }
})

export const agentOperations = query(AgentId, async (agentId) => {
  const rpc = service()
  const [reservations, notifications, memories] = await Promise.all([
    rpc.scheduledTasks(agentId, { state: 'open' }),
    rpc.notifications(agentId, { limit: 30 }),
    rpc.memories(agentId, { limit: 50 }),
  ])
  return {
    tasks: reservations.tasks,
    notifications: notifications.notifications,
    memories: memories.memories,
    moreMemories: Boolean(memories.nextBefore),
  }
})

export const readNotifications = command(AgentId, async (agentId) => {
  const rpc = service()
  let acknowledged = 0
  for (;;) {
    const page = await rpc.notifications(agentId, { unreadOnly: true, limit: UNREAD_COUNTED })
    if (page.notifications.length === 0) break
    await Promise.all(
      page.notifications.map((notification) =>
        rpc.readNotification(agentId, { seq: notification.seq }),
      ),
    )
    acknowledged += page.notifications.length
    if (page.notifications.length < UNREAD_COUNTED) break
  }
  void workspace().refresh()
  void agentOperations(agentId).refresh()
  return acknowledged
})

export const agentApprovals = query(
  v.object({ agentId: AgentId, cursor: v.optional(v.pipe(v.string(), v.uuid())) }),
  async ({ agentId, cursor }) => service().pendingApprovals(agentId, cursor ? { cursor } : {}),
)

export const sendInput = command(
  v.object({
    agentId: AgentId,
    requestId: v.pipe(v.string(), v.uuid()),
    content: MessageContent,
    whenBusy: v.picklist(['steer', 'followUp']),
    expectedVersion: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  }),
  async ({ agentId, ...message }) => {
    try {
      return await service().sendMessage(agentId, message)
    } catch (error) {
      if (error instanceof Error && error.message === 'stale_message_settings')
        return 'stale' as const
      throw error
    }
  },
)

export const cancelRun = command(AgentId, async (agentId) => {
  await service().cancel(agentId)
})

export const resolveApproval = command(
  v.object({
    agentId: AgentId,
    approvalId: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
    decision: v.picklist(['approve', 'deny']),
    scope: v.optional(v.picklist(['once', 'session', 'always'])),
    agentPermissions: v.optional(v.picklist(['standard', 'ask', 'web'])),
  }),
  async ({ agentId, ...request }) => {
    try {
      const result = await service().resolveDeferredCall(agentId, request)
      void agentApprovals({ agentId }).refresh()
      return result
    } catch (error) {
      if (error instanceof Error) {
        if (
          error.message === 'approval_not_pending:approved' ||
          error.message === 'approval_not_pending:consumed'
        )
          return { state: 'approved' as const }
        if (error.message === 'approval_not_pending:denied') return { state: 'denied' as const }
      }
      throw error
    }
  },
)

const ToolPolicySchema = v.picklist(['allow', 'ask', 'auto', 'deny'])

export const saveSettings = command(
  v.object({
    agentId: AgentId,
    requestId: v.pipe(v.string(), v.uuid()),
    expectedVersion: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
    provider: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
    modelId: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
    tools: v.pipe(
      v.array(
        v.object({
          name: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
          enabled: v.boolean(),
          policy: ToolPolicySchema,
          locked: v.optional(v.boolean()),
          writeConfirmation: v.optional(v.picklist(['auto', 'ask', 'mixed'])),
        }),
      ),
      v.maxLength(256),
    ),
  }),
  async ({ agentId, requestId, expectedVersion, ...edit }) => {
    const rpc = service()
    const [base] = await rpc.configHistory(agentId, { before: expectedVersion + 1, limit: 1 })
    if (base?.version !== expectedVersion) return 'conflict' as const
    try {
      return await rpc.updateConfig(agentId, {
        requestId,
        expectedVersion,
        settings: applyEdit(base.settings, edit),
        comment: 'UI: model and tools',
      })
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('version_conflict:'))
        return 'conflict' as const
      if (error instanceof Error && error.message.startsWith('mcp_assignment_invalid:'))
        return 'invalid-assignment' as const
      if (error instanceof TypeError && (await rpc.getConfig(agentId)).version === expectedVersion)
        return 'rejected' as const
      throw error
    }
  },
)
