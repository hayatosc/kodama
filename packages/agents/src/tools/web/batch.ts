import { LARGE_TOOL_OUTPUT_BYTES } from '../../lib/tool-output.ts'
import { parseJson, record } from './stream.ts'

/** How many searches or pages one call can carry besides its first. */
export const MAX_MORE = 9
export const BATCH_OUTPUT_BYTES = LARGE_TOOL_OUTPUT_BYTES * 5

/** Asks for everything in one call at the same time; each part keeps its own answer or error. */
export async function askAll(
  key: 'query' | 'url',
  first: string,
  more: readonly string[],
  ask: (argument: string) => Promise<string>,
): Promise<string> {
  const all = [...new Set([first, ...more.slice(0, MAX_MORE)])]
  if (all.length === 1) return ask(first)
  const results = await Promise.all(
    all.map(async (one): Promise<object> => ({ [key]: one, ...record(parseJson(await ask(one))) })),
  )
  return JSON.stringify({ results })
}
