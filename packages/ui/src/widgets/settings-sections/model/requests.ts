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

export function latestOnly() {
  let last = 0
  return {
    start: (): number => ++last,
    isLatest: (run: number): boolean => run === last,
  }
}
