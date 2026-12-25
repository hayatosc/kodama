import { useInterval } from '#shared/lib/effects/index.js'
import { formatDuration, formatElapsed } from './format.js'
import type { ToolCallState } from './message.js'

type Timed = { state: ToolCallState; durationMs: number; startedAt?: number | undefined }

export function useToolTime(source: () => Timed): { readonly current: string } {
  let now = $state(Date.now())
  const startedAt = $derived(source().startedAt ?? Date.now() - source().durationMs)
  const current = $derived.by(() => {
    const { state, durationMs } = source()
    return state === 'running'
      ? formatElapsed(Math.max(durationMs, now - startedAt))
      : formatDuration(durationMs)
  })
  useInterval(
    () => {
      now = Date.now()
    },
    () => (source().state === 'running' ? 1000 : null),
  )
  return {
    get current() {
      return current
    },
  }
}
