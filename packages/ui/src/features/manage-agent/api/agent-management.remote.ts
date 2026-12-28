import { command, query } from '$app/server'
import { error } from '@sveltejs/kit'
import * as v from 'valibot'
import { AvatarChoiceSchema } from '#entities/agent/index.js'
import { isServiceRefusal } from '#shared/api/failure.js'
import { agentService } from '#shared/server/agent-service.server.js'
import { HISTORY_PAGE } from '../model/agent.js'
import { DisplayName, Slug } from '../model/name.js'
import type { AgentSummary } from '@kodama/agents/protocol'

const AgentId = v.pipe(v.string(), v.uuid())
const PresetId = v.pipe(v.string(), v.regex(/^[a-z0-9-]{1,64}$/))
const Timezone = v.pipe(v.string(), v.minLength(1), v.maxLength(100))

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

export const mainAgentState = query(() => attempt(() => agentService().getMainAgent()))

export const agentPresets = query(() => attempt(() => agentService().listAgentPresets()))

export const createAgent = command(
  v.object({
    requestId: RequestId,
    displayName: DisplayName,
    slug: v.optional(Slug),
    avatar: v.optional(AvatarChoiceSchema),
  }),
  ({ requestId, displayName, slug, avatar }) =>
    attempt(() =>
      agentService().createAgent({
        requestId,
        displayName,
        ...(slug === undefined ? {} : { slug }),
        ...(avatar === undefined ? {} : { avatar }),
      }),
    ),
)

export const createAgentFromPreset = command(
  v.object({
    requestId: RequestId,
    presetId: PresetId,
    displayName: v.optional(DisplayName),
    slug: v.optional(Slug),
    timezone: v.optional(Timezone),
  }),
  ({ requestId, presetId, displayName, slug, timezone }) =>
    attempt(() =>
      agentService().createAgentFromPreset({
        requestId,
        presetId,
        ...(displayName === undefined ? {} : { displayName }),
        ...(slug === undefined ? {} : { slug }),
        ...(timezone === undefined ? {} : { timezone }),
      }),
    ),
)

export const applyAgentPreset = command(
  v.object({
    agentId: AgentId,
    requestId: RequestId,
    presetId: PresetId,
    timezone: v.optional(Timezone),
  }),
  ({ agentId, requestId, presetId, timezone }) =>
    attempt(() =>
      agentService().applyAgentPreset(agentId, {
        requestId,
        presetId,
        ...(timezone === undefined ? {} : { timezone }),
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

export const setMainAgent = command(
  v.object({
    agentId: AgentId,
    expectedAgentId: v.optional(AgentId),
    expectedGeneration: v.pipe(v.number(), v.integer(), v.minValue(0)),
  }),
  ({ agentId, expectedAgentId, expectedGeneration }) =>
    attempt(() =>
      agentService().setMainAgent({
        agentId,
        ...(expectedAgentId === undefined ? {} : { expectedAgentId }),
        expectedGeneration,
      }),
    ),
)

export const setAgentAvatar = command(
  v.object({ agentId: AgentId, avatar: v.nullable(AvatarChoiceSchema) }),
  ({ agentId, avatar }) => attempt(() => agentService().setAgentAvatar(agentId, avatar)),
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
