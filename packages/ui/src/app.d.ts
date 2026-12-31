/**
 * App-wide SvelteKit types: the operator Access admitted. The UI Worker's bindings are typed in
 * `cloudflare-workers.d.ts`.
 *
 * @module
 */

import type { Operator } from '#shared/server/access.js'

declare global {
  interface Window {
    takeEarlyClick(): HTMLButtonElement | null | undefined
  }

  namespace App {
    interface Locals {
      /** Set by `hooks.server.ts` for every request it lets through. */
      operator: Operator
    }
    interface PageState {
      /** Set on the history entry that opened settings, so closing them goes back to the entry before. */
      settingsOpened?: boolean
      workspaceFileOpened?: boolean
      reviewOpened?: boolean
      reviewPanel?: 'filters' | 'profile'
    }
  }
}

export {}
