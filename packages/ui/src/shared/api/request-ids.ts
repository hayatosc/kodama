import { answerWithin } from './answer-within.js'

export function requestIds(newId: () => string = () => crypto.randomUUID()) {
  const pending = new Map<string, string>()
  return {
    for(inputs: unknown): string {
      const key = JSON.stringify(inputs)
      const existing = pending.get(key)
      if (existing !== undefined) return existing
      const id = newId()
      pending.set(key, id)
      return id
    },
    done(inputs: unknown): void {
      pending.delete(JSON.stringify(inputs))
    },
    discard(): void {
      pending.clear()
    },
  }
}

/**
 * Runs commands that carry a request ID. The same inputs keep their ID until a command succeeds, so
 * repeating one whose answer was lost does not run it twice.
 */
export function createRepeatable(ids = requestIds()) {
  return async <T>(inputs: unknown, command: (requestId: string) => Promise<T>): Promise<T> => {
    const result = await answerWithin(command(ids.for(inputs)))
    ids.discard()
    return result
  }
}
