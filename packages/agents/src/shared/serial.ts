import { safeFailure } from './errors.ts'

export function serialQueue(): <T>(operation: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()
  return (operation) => {
    const run = tail.then(operation, operation)
    tail = run.catch(() => undefined)
    return run
  }
}

export function coalescingRunner(
  work: () => Promise<void>,
  label: string,
): { start: () => void; running: () => boolean } {
  let current: Promise<void> | undefined
  let again = false
  const start = (): void => {
    if (current !== undefined) {
      again = true
      return
    }
    current = work()
      .catch((error: unknown) => console.error(label, safeFailure(error)))
      .finally(() => {
        current = undefined
        if (!again) return
        again = false
        start()
      })
  }
  return { start, running: () => current !== undefined }
}
