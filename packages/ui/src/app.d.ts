/**
 * App-wide SvelteKit types: the operator Access admitted. The UI Worker's bindings are typed in
 * `cloudflare-workers.d.ts`.
 *
 * @module
 */

import type { Operator } from '#shared/lib/access.js'

declare global {
  namespace App {
    interface Locals {
      /** Set by `hooks.server.ts` for every request it lets through. */
      operator: Operator
    }
  }
}

export {}
