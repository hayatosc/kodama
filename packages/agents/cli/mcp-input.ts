/** Bounded reader for secret-bearing MCP inputs to the CLI and its adapter. @module */

/** Stop consuming raw bytes on overflow; decode only after a complete bounded read. */
export async function readMcpInput(source: AsyncIterable<Uint8Array>): Promise<string> {
  const bytes = new Uint8Array(65_536)
  let size = 0
  try {
    for await (const chunk of source) {
      size += chunk.byteLength
      if (size > bytes.length) break
      bytes.set(chunk, size - chunk.byteLength)
    }
  } catch {
    throw new Error('Cannot read MCP input')
  }
  if (size > bytes.length) throw new Error('MCP request exceeds 64 KiB')
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      bytes.subarray(0, size),
    )
  } catch {
    throw new Error('MCP input must be valid UTF-8')
  }
}
