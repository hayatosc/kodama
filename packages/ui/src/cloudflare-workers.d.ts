/**
 * The UI Worker's bindings, as `@sveltejs/adapter-cloudflare` provides them through the
 * `cloudflare:workers` module: the deployed Worker's environment, or in `vite dev` the platform
 * proxy built from wrangler.jsonc.
 *
 * @module
 */

declare module 'cloudflare:workers' {
  import type { UiEnv } from '#shared/api/agent-service.js'

  /** Each binding may be missing, as in a `vite dev` started without them. */
  export const env: Partial<UiEnv>
}
