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
