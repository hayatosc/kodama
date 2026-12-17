/**
 * The workspace's reads and commands against `AgentService`, as SvelteKit remote functions. Each
 * runs in the UI Worker after `hooks.server.ts` authenticated the operator; arguments are
 * validated here and again by `AgentService`.
 *
 * @module
 */

import { command, getRequestEvent, query } from '$app/server'
import * as v from 'valibot'
import { isReadable } from '#entities/agent/index.js'
import { MESSAGE_CONTENT_MAX_LENGTH } from '#shared/lib/message-limit.js'
import { agentService } from '#shared/server/agent-service.server.js'
import { applyEdit } from '../model/connect.js'
import type { AgentServiceRpc } from '#shared/api/agent-service.js'

const service = (): AgentServiceRpc => agentService()

/** Unread notifications counted per agent; the sidebar shows anything above 99 as 「99+」. */
const UNREAD_COUNTED = 100

/** An agent UUID, as `AgentService` takes it. */
const AgentId = v.pipe(v.string(), v.uuid())

/** The registry rows, the unread notifications of each working agent, and who is signed in. */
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

/**
 * The providers the first agent (`seed`) needs a credential for and has none; it can be made once
 * none is missing.
 */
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

/** Makes the installation's first agent (`seed`); seeding one that already has it changes nothing. */
export const createFirstAgent = command(async () => {
  await service().seed()
  void workspace().refresh()
})

/** The registered tools and the model catalog. */
export const catalog = query(async () => service().catalog())

/** Only the send target's versions; admission must not wait for sidebar unread counts. */
export const agentVersions = query(AgentId, async (agentId) => {
  const { desiredVersion, appliedVersion } = await service().getAgent(agentId)
  return { desiredVersion, appliedVersion }
})

/** Configuration is also available for dedicated and provisioning agents. */
export const agentDetails = query(AgentId, async (agentId) => ({
  config: await service().getConfig(agentId),
}))

/** Operational reads require a readable working agent. A failure is not an empty list. */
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

/**
 * Acknowledge every unread notification of the agent the operator opened (exact-seq
 * acks). Opening a conversation is the read transition: afterwards the registry recount
 * drops the badge and the activity feed is no longer bold for those rows. Reads and acks
 * in batches of the sidebar counting limit so older unread rows remain reachable when
 * more than that are pending.
 */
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

/** Pending approvals are paged independently from decision history. */
export const agentApprovals = query(
  v.object({ agentId: AgentId, cursor: v.optional(v.pipe(v.string(), v.uuid())) }),
  async ({ agentId, cursor }) => service().pendingApprovals(agentId, cursor ? { cursor } : {}),
)

/**
 * Send the operator's message. `steer` joins the running turn after its current tool round;
 * `followUp` waits behind it. Either starts a run at once when the agent is idle. The browser
 * names each message with `requestId`, so sending it again after a lost answer admits it once.
 */
export const sendInput = command(
  v.object({
    agentId: AgentId,
    requestId: v.pipe(v.string(), v.uuid()),
    content: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(MESSAGE_CONTENT_MAX_LENGTH)),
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

/** Stop the agent's run and withdraw its queued input. */
export const cancelRun = command(AgentId, async (agentId) => {
  await service().cancel(agentId)
})

/** Approve or deny a call the agent deferred for approval. */
export const resolveApproval = command(
  v.object({
    agentId: AgentId,
    approvalId: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
    decision: v.picklist(['approve', 'deny']),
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

/**
 * Write the model and tools the details pane edited as a new configuration version on top of
 * `expectedVersion`. It applies from the agent's next turn.
 */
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
        }),
      ),
      v.maxLength(256),
    ),
  }),
  async ({ agentId, requestId, expectedVersion, ...edit }) => {
    const rpc = service()
    // Replays must reach updateConfig even when the original write already advanced the version.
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
