export type Kept<Draft> = { latest?: Draft }

export function reconciled<Saved, Draft>(
  saved: () => Saved | undefined,
  reconcile: (saved: Saved, draft: Draft | undefined) => Draft,
  kept: Kept<Draft> = {},
): { current: Draft | undefined } {
  let current = $derived.by(() => {
    const next = saved()
    if (next !== undefined) kept.latest = reconcile(next, kept.latest)
    return kept.latest
  })
  return {
    get current() {
      return current
    },
    set current(draft) {
      if (draft === undefined) delete kept.latest
      else kept.latest = draft
      current = draft
    },
  }
}
