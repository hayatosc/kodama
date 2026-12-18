import { command, query } from '$app/server'
import { error } from '@sveltejs/kit'
import * as v from 'valibot'
import { isServiceRefusal } from '#shared/api/failure.js'
import { agentService } from '#shared/server/agent-service.server.js'
import { HISTORY_PAGE } from '../model/agent.js'
import { DisplayName, Slug } from '../model/name.js'
import type { AgentSummary } from '@kodama/agents/protocol'

const AgentId = v.pipe(v.string(), v.uuid())

function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure)
}

const RequestId = v.pipe(v.string(), v.uuid())

async function attempt<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (failure) {
    error(isServiceRefusal(failure) ? 400 : 502, messageOf(failure))
  }
}

export const adminAgents = query(() => attempt(() => agentService().listAgents()))

export const createAgent = command(
  v.object({ requestId: RequestId, displayName: DisplayName, slug: v.optional(Slug) }),
  ({ requestId, displayName, slug }) =>
    attempt(() =>
      agentService().createAgent({
        requestId,
        displayName,
        ...(slug === undefined ? {} : { slug }),
      }),
    ),
)

export const agentConfig = query(AgentId, (agentId) =>
  attempt(async () => {
    const rpc = agentService()
    const agent = await rpc.getAgent(agentId)
    const removed = agent.status === 'deleting' || agent.status === 'deleted'
    const [config, history] = removed
      ? [undefined, []]
      : await Promise.all([
          rpc.getConfig(agentId),
          rpc.configHistory(agentId, { limit: HISTORY_PAGE }),
        ])
    return { agent, config, history }
  }),
)

export const renameAgent = command(
  v.object({
    agentId: AgentId,
    displayName: v.optional(DisplayName),
    slug: v.optional(v.union([Slug, v.literal('')])),
  }),
  async ({ agentId, displayName, slug }) => {
    return attempt(() =>
      agentService().renameAgent(agentId, {
        ...(displayName === undefined ? {} : { displayName }),
        ...(slug === undefined ? {} : { slug: slug === '' ? null : slug }),
      }),
    )
  },
)

const LifecycleAction = v.picklist(['pause', 'resume', 'archive', 'restore', 'delete'])

export const moveAgent = command(
  v.object({ agentId: AgentId, action: LifecycleAction }),
  async ({ agentId, action }) => {
    const rpc = agentService()
    return attempt(async () => {
      let result: AgentSummary
      switch (action) {
        case 'pause':
          result = await rpc.pauseAgent(agentId)
          break
        case 'resume':
          result = await rpc.resumeAgent(agentId)
          break
        case 'archive':
          result = await rpc.archiveAgent(agentId)
          break
        case 'restore':
          result = await rpc.restoreAgent(agentId)
          break
        case 'delete':
          result = await rpc.deleteAgent(agentId)
          break
      }
      return result
    })
  },
)
