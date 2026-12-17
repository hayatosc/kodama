/**
 * Keeps `aria-invalid` in step with `:user-invalid`, which browsers do not expose to assistive
 * technology on their own. The control reads as valid until the user has interacted with it,
 * then as invalid while it matches `:user-invalid`.
 *
 * @module
 */

import { on } from 'svelte/events'
import type { Attachment } from 'svelte/attachments'

/** The controls `:user-invalid` applies to. */
type FormControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement

/**
 * An attachment that syncs `aria-invalid` from `:user-invalid` on blur, change, input, and a
 * blocked submit, and after a form reset.
 */
export const syncUserInvalid: Attachment<FormControl> = (control) => {
  let resetTimer: ReturnType<typeof setTimeout> | undefined
  const sync = (): void => {
    control.setAttribute('aria-invalid', String(control.matches(':user-invalid')))
  }
  const afterReset = (): void => {
    clearTimeout(resetTimer)
    resetTimer = setTimeout(sync)
  }
  sync()
  const events = ['blur', 'change', 'input', 'invalid'] as const
  const stops = events.map((type) => on(control, type, sync))
  if (control.form) stops.push(on(control.form, 'reset', afterReset))
  return () => {
    clearTimeout(resetTimer)
    for (const stop of stops) stop()
  }
}
