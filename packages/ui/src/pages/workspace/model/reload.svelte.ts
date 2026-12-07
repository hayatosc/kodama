/**
 * Reading an agent's details again before its settings can be edited, so no edit starts from a
 * stale version.
 *
 * @module
 */
import { reconnectDelay } from './connect.js'

/**
 * Reads the shown agent's details again, retrying with backoff while that agent stays shown, and
 * locks its settings until the read succeeds.
 *
 * @param read - Reads one agent's details.
 * @param shown - The agent shown now.
 * @param onfail - Told about the first failure of each reload.
 */
export function createSettingsReload(
  read: (agentId: string) => Promise<unknown>,
  shown: () => string | undefined,
  onfail: (error: unknown) => void,
) {
  let settling: string | undefined = $state()
  let timer: ReturnType<typeof setTimeout> | undefined
  /** Numbers the reads, so only the latest one unlocks or retries. */
  let run = 0

  function stop(): void {
    clearTimeout(timer)
    run++
    settling = undefined
  }

  function reload(agentId: string, wait = 0): void {
    if (shown() !== agentId) {
      // A late response still refreshes its own agent, but does not own the visible lock or retry.
      void read(agentId).catch(() => undefined)
      return
    }
    clearTimeout(timer)
    const current = ++run
    settling = agentId
    read(agentId).then(
      () => {
        if (current === run) settling = undefined
      },
      (error: unknown) => {
        if (current !== run) return
        // An agent no longer shown, such as one just deleted, is not read again.
        if (shown() !== agentId) return stop()
        if (wait === 0) onfail(error)
        const next = reconnectDelay(wait, 0)
        timer = setTimeout(() => (shown() === agentId ? reload(agentId, next) : stop()), next)
      },
    )
  }

  return {
    /** Whether `agentId`'s settings wait for a reload. */
    locked(agentId: string | undefined): boolean {
      return settling !== undefined && settling === agentId
    },
    reload,
    dispose: stop,
  }
}
