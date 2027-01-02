import type { InferEnv } from 'cf/config'
import type { agentConfig } from '../cloudflare.config.ts'

export type DefaultModelEnv = Pick<AgentEnv, 'DEFAULT_MODEL_PROVIDER' | 'DEFAULT_MODEL_ID'> & {
  OPENAI_BASE_URL?: string
}

export interface MemoryModelEnv extends DefaultModelEnv {
  MEMORY_MODEL_PROVIDER: string
  MEMORY_MODEL_ID: string
}

export interface McpPresetEnv {
  GITHUB_MCP_CLIENT_ID?: string
  GITHUB_MCP_CLIENT_SECRET?: string
}

export type AgentEnv = InferEnv<typeof agentConfig> &
  McpPresetEnv & {
    REVIEW_STATUS?: Pick<Fetcher, 'fetch'>
    OPENAI_BASE_URL?: string
    KODAMA_CLOCK_OFFSET_MS?: string
    KODAMA_EXTRACT_IDLE_DELAY_MS?: string
  }

export function resolveOpenaiBaseUrl(
  value: string | undefined,
  devBuild: boolean,
): string | undefined {
  if (!devBuild) return undefined
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

export function openaiBaseUrl(env: { OPENAI_BASE_URL?: string }): string | undefined {
  return resolveOpenaiBaseUrl(env.OPENAI_BASE_URL, import.meta.env?.DEV === true)
}

export function resolveDevClockOffsetMs(value: string | undefined, devBuild: boolean): number {
  if (!devBuild) return 0
  const trimmed = value?.trim()
  if (!trimmed) return 0
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0
}

export function devClockNowMs(
  env: { KODAMA_CLOCK_OFFSET_MS?: string },
  realNow: number = Date.now(),
): number {
  return (
    realNow + resolveDevClockOffsetMs(env.KODAMA_CLOCK_OFFSET_MS, import.meta.env?.DEV === true)
  )
}

export function resolveDevExtractIdleDelayMs(
  value: string | undefined,
  devBuild: boolean,
): number | undefined {
  if (!devBuild) return undefined
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : undefined
}

export function devExtractIdleDelayMs(env: {
  KODAMA_EXTRACT_IDLE_DELAY_MS?: string
}): number | undefined {
  return resolveDevExtractIdleDelayMs(
    env.KODAMA_EXTRACT_IDLE_DELAY_MS,
    import.meta.env?.DEV === true,
  )
}
