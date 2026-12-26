import { createSubscriber } from 'svelte/reactivity'

const MINUTE_MS = 60_000

export function createMinuteClock(): { readonly current: Date } {
  const subscribe = createSubscriber((update) => {
    let timer: ReturnType<typeof setTimeout>
    function schedule(): void {
      timer = setTimeout(
        () => {
          update()
          schedule()
        },
        MINUTE_MS - (Date.now() % MINUTE_MS),
      )
    }
    schedule()
    return () => clearTimeout(timer)
  })
  return {
    get current() {
      subscribe()
      return new Date()
    },
  }
}
