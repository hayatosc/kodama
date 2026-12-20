import { boundOutput, utf8ByteLength } from '@earendil-works/chord/output'
import { expect, it } from 'vite-plus/test'
import { TOOL_OUTPUT_BYTES, TOOL_OUTPUT_LINES, toolLines, toolList } from './tool-output.ts'

const limits = { maxBytes: TOOL_OUTPUT_BYTES, maxLines: TOOL_OUTPUT_LINES, retain: 'head' } as const

it('reserves the serialized byte size of a multibyte cursor', () => {
  const rows = [
    { name: 'first', text: 'a'.repeat(100) },
    { name: '語'.repeat(30), text: 'b'.repeat(TOOL_OUTPUT_BYTES - 180) },
    { name: 'x'.repeat(31), text: 'c'.repeat(100) },
  ]
  const listing = toolList(
    rows,
    50,
    (row) => row.text,
    (row) => row.name,
  )
  expect(utf8ByteLength(listing)).toBeLessThanOrEqual(TOOL_OUTPUT_BYTES)
  expect(listing).toBe('a'.repeat(100) + '\n[Continue with cursor=first]')
})

it('counts the trailing newline and the continuation when an entry reaches the line limit', () => {
  const footer = 'continue'
  const prefix = '#42 user: '
  const text = '段落\n'.repeat(TOOL_OUTPUT_LINES - 1)
  const output = toolLines([footer])
  expect(output.append(prefix + text)).toBe(false)
  const chunk = output.firstChunk(prefix, text)
  expect(chunk.length).toBeLessThan(text.length)
  expect(text.startsWith(chunk)).toBe(true)
  expect(boundOutput([...output.lines, footer].join('\n'), limits).droppedBytes).toBe(0)
})

it('leaves a nonempty continuation at the byte boundary without splitting a Unicode character', () => {
  const footer = 'continue'
  const prefix = '#42 user: '
  const available = TOOL_OUTPUT_BYTES - utf8ByteLength(prefix + footer)
  for (const last of ['a', '日', '🌱']) {
    const text = 'a'.repeat(available - utf8ByteLength(last)) + last
    const output = toolLines([footer])
    expect(output.append(prefix + text)).toBe(false)
    const chunk = output.firstChunk(prefix, text)
    expect(text.slice(chunk.length)).toBe(last)
    expect(boundOutput([...output.lines, footer].join('\n'), limits).droppedBytes).toBe(0)
  }
})
