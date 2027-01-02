import * as v from 'valibot'
import { AgentDoc, configure, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Harness, AgentChange } from '@earendil-works/pi-durable'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { AgentConfig, AgentSettings } from '../../../protocol.ts'
import { agentTools, resolveTools } from '../../capabilities/index.ts'
import { sharedSpacesSchema } from '../../registry/config/settings.ts'

function toolChange(
  selected: readonly string[],
  mcp: AgentConfig['mcp'] = [],
): AgentChange['tools'] {
  resolveTools(selected.filter((name) => !mcp.some((tool) => tool.modelName === name)))
  return { remove: agentTools.filter((tool) => !selected.includes(tool.name)) }
}

export function agentChange(config: AgentConfig): AgentChange {
  return {
    model: config.model,
    instructions: config.systemPrompt,
    thinkingLevel: config.thinkingLevel,
    tools: toolChange(config.tools, config.mcp),
  }
}

function selectedTools(
  stored: string[] | { remove: string[] },
  mcp: AgentConfig['mcp'] = [],
): string[] {
  const names = [...agentTools.map((tool) => tool.name), ...mcp.map((tool) => tool.modelName)]
  if (Array.isArray(stored)) return names.filter((name) => stored.includes(name))
  return names.filter((name) => !stored.remove.includes(name))
}

export async function initializeAgentConfig(
  harness: Harness,
  defaults: AgentConfig,
  applied?: AgentSettings,
): Promise<void> {
  await harness.commit(async (tx) => {
    const state = await tx.doc(AgentDoc, ROOT_CONVERSATION_ID)
    if (state.instructions === undefined) {
      await configure(tx, ROOT_CONVERSATION_ID, { instructions: defaults.systemPrompt })
    }
    if (applied) {
      await configure(tx, ROOT_CONVERSATION_ID, { tools: toolChange(applied.tools, applied.mcp) })
    } else if (Array.isArray(state.tools)) {
      await configure(tx, ROOT_CONVERSATION_ID, { tools: toolChange(selectedTools(state.tools)) })
    }
  }, BACKGROUND_CONTEXT)
}

async function readAgentConfig(
  harness: Harness,
  sharedSpaces: readonly string[],
  mcp: AgentConfig['mcp'] = [],
): Promise<AgentConfig> {
  const state = await harness.snapshot(AgentDoc, ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT)
  if (!state?.model || state.instructions === undefined || !state.thinkingLevel) {
    throw new Error('Agent configuration is incomplete')
  }
  return {
    model: { ...state.model },
    systemPrompt: state.instructions,
    thinkingLevel: state.thinkingLevel,
    tools: state.tools ? selectedTools(state.tools, mcp) : [],
    ...(mcp.length ? { mcp } : {}),
    sharedSpaces: [...sharedSpaces],
  }
}

export const SHARED_SPACES_KEY = 'kodama:shared-spaces'

export async function readSharedSpaces(
  storage: DurableObjectStorage,
  defaults: readonly string[],
): Promise<string[]> {
  const stored = v.safeParse(sharedSpacesSchema, await storage.get(SHARED_SPACES_KEY))
  return stored.success ? stored.output : [...defaults]
}

export interface ConfigStore {
  harness: Harness
  storage: DurableObjectStorage
  defaults: AgentConfig
  mcp?: AgentConfig['mcp']
}

export async function readConfig(store: ConfigStore): Promise<AgentConfig> {
  const spaces = await readSharedSpaces(store.storage, store.defaults.sharedSpaces)
  return readAgentConfig(store.harness, spaces, store.mcp)
}
