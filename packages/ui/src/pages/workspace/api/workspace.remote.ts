/**
 * The workspace's reads and commands against `AgentService`, as SvelteKit remote functions. Each
 * runs in the UI Worker after `hooks.server.ts` authenticated the operator; arguments are
 * validated here and again by `AgentService`.
 *
 * @module
 */

import { command, getRequestEvent, query } from '$app/server'
import { error } from '@sveltejs/kit'
import * as v from 'valibot'
import { MESSAGE_CONTENT_MAX_LENGTH } from '#shared/lib/message-limit.js'
import { agentService } from '#shared/server/agent-service.server.js'
import { applyEdit, isListed } from '../model/connect.js'
import type { AgentServiceRpc } from '#shared/api/agent-service.js'

const service = (): AgentServiceRpc => agentService()

/** Unread notifications counted per agent; the sidebar shows anything above 99 as 「99+」. */
const UNREAD_COUNTED = 100

/** An agent UUID, as `AgentService` takes it. */
const AgentId = v.pipe(v.string(), v.uuid())

/** The value of a read, or `fallback` when the agent's state does not admit it. */
async function orElse<T>(read: Promise<T>, fallback: T): Promise<T> {
  try {
    return await read
  } catch {
    return fallback
  }
}

/** The registry rows, the unread notifications of each working agent, and who is signed in. */
export const workspace = query(async () => {
  const rpc = service()
  const agents = await rpc.listAgents()
  const unread = Object.fromEntries(
    await Promise.all(
      agents
        .filter((agent) => agent.kind === 'working' && isListed(agent))
        .map(
          async (agent) =>
            [
              agent.agentId,
              (
                await orElse(
                  rpc.notifications(agent.agentId, {
                    unreadOnly: true,
                    limit: UNREAD_COUNTED,
                  }),
                  {
                    notifications: [],
                  },
                )
              ).notifications.length,
            ] as const,
        ),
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
  const [needed, registered] = await Promise.all([rpc.seedProviders(), rpc.listCredentials()])
  return needed.filter(
    (provider) =>
      !registered.some(
        (credential) => credential.provider === provider && credential.status === 'active',
      ),
  )
})

/** Makes the installation's first agent (`seed`); seeding one that already has it changes nothing. */
export const createFirstAgent = command(async () => {
  await service().seed()
  void workspace().refresh()
})

/** The registered tools and the model catalog. */
export const catalog = query(async () => service().catalog())

/** What the details pane and the conversation show about one agent. */
export const agentDetails = query(AgentId, async (agentId) => {
  const rpc = service()
  const [config, tasks, notifications, memories] = await Promise.all([
    rpc.getConfig(agentId),
    orElse(rpc.scheduledTasks(agentId), { tasks: [] }),
    orElse(rpc.notifications(agentId, { limit: 30 }), { notifications: [] }),
    orElse(rpc.memories(agentId, { limit: 50 }), { memories: [] }),
  ])
  return {
    config,
    tasks: tasks.tasks,
    notifications: notifications.notifications,
    memories: memories.memories,
  }
})

/** Deferred approvals for a readable working agent. Failures are not an empty list. */
export const agentApprovals = query(AgentId, async (agentId) => service().deferredCalls(agentId))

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
  }),
  async ({ agentId, requestId, content, whenBusy }) =>
    service().sendMessage(agentId, { requestId, content, whenBusy }),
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
  }),
  async ({ agentId, approvalId, decision }) => {
    const result = await service().resolveDeferredCall(agentId, { approvalId, decision })
    void agentApprovals(agentId).refresh()
    return result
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
    expectedVersion: v.pipe(v.number(), v.integer(), v.minValue(1)),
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
  async ({ agentId, expectedVersion, ...edit }) => {
    const rpc = service()
    const current = await rpc.getConfig(agentId)
    if (current.version !== expectedVersion)
      error(409, 'The settings changed elsewhere; reload them before saving')
    const result = await rpc.updateConfig(agentId, {
      requestId: crypto.randomUUID(),
      expectedVersion,
      settings: applyEdit(current.settings, edit),
      comment: 'UI: model and tools',
    })
    void agentDetails(agentId).refresh()
    return result
  },
)
