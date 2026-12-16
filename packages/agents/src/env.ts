/**
 * The Worker's bindings as a type, inferred from `cloudflare.config.ts`.
 *
 * @module
 */
import type { InferEnv } from 'cf/config'
import type { agentConfig } from '../cloudflare.config.ts'

// Keep RPC types independent of the consuming UI Worker's global Env declaration.
/**
 * Bindings, variables, and secrets of the agents Worker.
 *
 * @remarks
 * Inferred from the Worker config rather than the global `Env`, so RPC types stay independent of a
 * consuming UI Worker's own `Env` declaration.
 */
// OPENAI_BASE_URL exists only in the development config (see cloudflare.config.ts), so it is
// declared here as optional rather than inferred: production builds have no such binding.
export type AgentEnv = InferEnv<typeof agentConfig> & {
  OPENAI_BASE_URL?: string
  /** Dev-only clock offset for e2e (see resolveDevClockOffsetMs). */
  KODAMA_CLOCK_OFFSET_MS?: string
  /** Dev-only extraction idle-delay override for e2e (see resolveDevExtractIdleDelayMs). */
  KODAMA_EXTRACT_IDLE_DELAY_MS?: string
}

/**
 * Resolve the OpenAI base URL override for a build. Outside dev builds (Vite replaces
 * `import.meta.env.DEV` at build time; it is absent in the production bundle) the override is
 * always ignored, whatever the deployed env contains.
 */
export function resolveOpenaiBaseUrl(
  value: string | undefined,
  devBuild: boolean,
): string | undefined {
  if (!devBuild) return undefined
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

/** The dev-only OpenAI base URL override, gated on this being a dev build. */
export function openaiBaseUrl(env: { OPENAI_BASE_URL?: string }): string | undefined {
  return resolveOpenaiBaseUrl(env.OPENAI_BASE_URL, import.meta.env?.DEV === true)
}

/**
 * Resolve the dev clock offset in milliseconds. Outside dev builds the offset is always
 * ignored (Vite replaces `import.meta.env.DEV` at build time; it is absent in production
 * bundles), as it is for empty, unparseable, or negative values.
 */
export function resolveDevClockOffsetMs(value: string | undefined, devBuild: boolean): number {
  if (!devBuild) return 0
  const trimmed = value?.trim()
  if (!trimmed) return 0
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0
}

/** The dev-only clock reading (real now plus the resolved offset), gated on a dev build. */
export function devClockNowMs(
  env: { KODAMA_CLOCK_OFFSET_MS?: string },
  realNow: number = Date.now(),
): number {
  return (
    realNow + resolveDevClockOffsetMs(env.KODAMA_CLOCK_OFFSET_MS, import.meta.env?.DEV === true)
  )
}

/**
 * Resolve the dev extraction idle-delay override in milliseconds, or `undefined` to keep
 * the production default. Outside dev builds the override is always ignored.
 */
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

/** The dev-only extraction idle-delay override, gated on this being a dev build. */
export function devExtractIdleDelayMs(env: {
  KODAMA_EXTRACT_IDLE_DELAY_MS?: string
}): number | undefined {
  return resolveDevExtractIdleDelayMs(
    env.KODAMA_EXTRACT_IDLE_DELAY_MS,
    import.meta.env?.DEV === true,
  )
}
