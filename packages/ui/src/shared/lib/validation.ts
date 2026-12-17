import * as v from 'valibot'

/** The first problem the schema finds with the value, as its message, or undefined when it passes. */
export function issueOf(schema: v.GenericSchema, value: unknown): string | undefined {
  const result = v.safeParse(schema, value)
  return result.success ? undefined : result.issues[0].message
}
