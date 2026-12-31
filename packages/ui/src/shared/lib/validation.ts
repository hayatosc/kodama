import * as v from 'valibot'

/** The first problem the schema finds with the value, as its message, or undefined when it passes. */
export function issueOf(schema: v.GenericSchema, value: unknown): string | undefined {
  const result = v.safeParse(schema, value)
  return result.success ? undefined : result.issues[0].message
}

/** Says how far a text is over its limit, so that a long paste is kept instead of cut by maxlength. */
export function lengthIssue(text: string, limit: number): string | undefined {
  if (text.length <= limit) return undefined
  const [allowed, current] = [limit, text.length].map((count) => count.toLocaleString('ja-JP'))
  return `${allowed}文字以内にしてください（現在${current}文字）`
}
