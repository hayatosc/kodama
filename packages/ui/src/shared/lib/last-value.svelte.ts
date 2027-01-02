export function held<T>(source: () => T | undefined, initial: T): { readonly current: T } {
  let latest = initial
  const current = $derived.by(() => {
    const next = source()
    if (next !== undefined) latest = next
    return latest
  })
  return {
    get current() {
      return current
    },
  }
}
