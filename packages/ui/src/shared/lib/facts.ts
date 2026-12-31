/** Joins short facts for a plain-text line; the wide space separates them without a mark. */
export function joinFacts(facts: readonly (string | false | 0 | null | undefined)[]): string {
  return facts.filter(Boolean).join('\u3000')
}
