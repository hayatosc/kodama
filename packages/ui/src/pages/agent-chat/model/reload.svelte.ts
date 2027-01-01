import { reconnectDelay } from '../../../widgets/app-shell/model/view-models.js'

export function createSettingsReload(
  read: (agentId: string) => Promise<unknown>,
  shown: () => string | undefined,
  onfail: (error: unknown) => void,
) {
  let settling: string | undefined = $state()
  let timer: ReturnType<typeof setTimeout> | undefined
  let run = 0

  function stop(): void {
    clearTimeout(timer)
    run++
    settling = undefined
  }

  function reload(agentId: string, wait = 0): void {
    if (shown() !== agentId) {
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
        if (shown() !== agentId) return stop()
        if (wait === 0) onfail(error)
        const next = reconnectDelay(wait, 0)
        timer = setTimeout(() => (shown() === agentId ? reload(agentId, next) : stop()), next)
      },
    )
  }

  return {
    locked(agentId: string | undefined): boolean {
      return settling !== undefined && settling === agentId
    },
    reload,
    dispose: stop,
  }
}
