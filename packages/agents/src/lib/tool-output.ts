import { boundOutput, utf8ByteLength } from '@earendil-works/chord/output'

export const TOOL_OUTPUT_BYTES = 50 * 1024
export const TOOL_OUTPUT_LINES = 2_000
export const LARGE_TOOL_OUTPUT_BYTES = 128 * 1024
export const PREVIEW_BYTES = 16_000

export function toolLines(reserve: readonly string[]) {
  const lines: string[] = []
  let bytes = TOOL_OUTPUT_BYTES - utf8ByteLength(reserve.join('\n'))
  let remaining = TOOL_OUTPUT_LINES - reserve.length
  const append = (line: string) => {
    const size = utf8ByteLength(line) + 1
    if (size > bytes) return false
    const count = line.split('\n').length
    if (count > remaining) return false
    bytes -= size
    remaining -= count
    lines.push(line)
    return true
  }
  const firstChunk = (prefix: string, text: string) => {
    const chunk = boundOutput(text, {
      maxBytes: bytes - utf8ByteLength(prefix) - 1,
      maxLines: remaining - 1,
      retain: 'head',
    })
    lines.push(prefix + chunk.text)
    return chunk.text
  }
  return { lines, append, firstChunk }
}

export function toolList<T>(
  rows: T[],
  limit: number,
  describe: (row: T) => string,
  cursor: (row: T) => string,
): string {
  const footer = (row: T) => `[Continue with cursor=${cursor(row)}]`
  const reserve = rows.reduce((line, row) => {
    const next = footer(row)
    return utf8ByteLength(next) > utf8ByteLength(line) ? next : line
  }, '')
  const output = toolLines([reserve])
  for (const [index, row] of rows.entries()) {
    if (index < limit && output.append(describe(row))) continue
    const last = rows[index - 1]
    if (last === undefined) throw new Error('Tool list item exceeds the output limit')
    output.lines.push(footer(last))
    break
  }
  return output.lines.join('\n')
}

export function toolPage<T>(items: T[], emptyPage: unknown = []): T[] {
  let bytes = utf8ByteLength(JSON.stringify(emptyPage))
  for (const [index, item] of items.entries()) {
    bytes += utf8ByteLength(JSON.stringify(item)) + (index === 0 ? 0 : 1)
    // A single large record must still advance the cursor.
    if (index > 0 && bytes > TOOL_OUTPUT_BYTES) return items.slice(0, index)
  }
  return items
}

export function shortTitle(text: string): string {
  const characters = Array.from(text.replace(/\s+/gu, ' ').trim())
  return characters.length > 40 ? `${characters.slice(0, 40).join('')}…` : characters.join('')
}

export function preview(value: string, budget = PREVIEW_BYTES): string {
  if (utf8ByteLength(value) <= budget) return value
  const gap = '\n[...]\n'
  const maxBytes = Math.floor((budget - gap.length) / 2)
  const limits = { maxBytes, maxLines: maxBytes }
  const head = boundOutput(value, { ...limits, retain: 'head' })
  const tail = boundOutput(value, { ...limits, retain: 'tail' })
  return head.text + gap + tail.text
}
