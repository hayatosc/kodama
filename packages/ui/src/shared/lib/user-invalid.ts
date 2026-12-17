import { on } from 'svelte/events'
import type { Attachment } from 'svelte/attachments'

type FormControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement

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
