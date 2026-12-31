import { goto } from '$app/navigation'
import { resolve } from '$app/paths'
import { page } from '$app/state'
import { parseSettingsHash, settingsHash, type Section } from '#shared/config/settings-route.js'
import { watch } from '#shared/lib/effects/index.js'

const TYPING_MS = 250

export function goToSettings(hash: `#settings${string}`): void {
  void goto(
    page.route.id === '/(workspace)/agents/[id]' && page.params.id
      ? resolve(`/(workspace)/agents/[id]${hash}`, { id: page.params.id })
      : resolve(hash),
    { reset: false, replace: true, state: page.state, persistState: true },
  )
}

/** Keeps how a list is narrowed in the address, so a reload or a shared link shows the same rows. */
export function keepFiltersInUrl(
  section: Section,
  filters: () => Record<string, string | undefined>,
): void {
  watch(
    () => {
      const set = new URLSearchParams()
      for (const [name, value] of Object.entries(filters())) if (value) set.set(name, value)
      return set.toString()
    },
    (narrowed) => {
      const timer = setTimeout(() => {
        const route = parseSettingsHash(page.url.hash)
        if (route?.section !== section) return
        const hash = settingsHash(route)
        const next = narrowed ? (`${hash}?${narrowed}` as const) : hash
        if (page.url.hash !== next) goToSettings(next)
      }, TYPING_MS)
      return () => clearTimeout(timer)
    },
  )
}
