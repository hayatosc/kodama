/**
 * App-wide SvelteKit types: the operator Access admitted. The UI Worker's bindings are typed in
 * `cloudflare-workers.d.ts`.
 *
 * @module
 */

import type { InitialReads, Registry } from '#pages/workspace/index.js'
import type { Operator } from '#shared/server/access.js'

declare global {
  namespace App {
    interface Locals {
      /** Set by `hooks.server.ts` for every request it lets through. */
      operator: Operator
    }
    interface PageData {
      registry?: Registry | undefined
      initial?: InitialReads
    }
    interface PageState {
      /** Set on the history entry that opened settings, so closing them goes back to the entry before. */
      settingsOpened?: boolean
    }
  }
}

export {}
