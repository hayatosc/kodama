const UNMARKED_ENCODINGS = ['utf-8', 'shift_jis'] as const

/** Decode text the way the file preview does: UTF-16 by its mark, then UTF-8, then Shift_JIS. */
export function decodeText(bytes: Uint8Array): { text: string; encoding: string } | undefined {
  const marked =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : undefined
  if (!marked && bytes.includes(0)) return undefined
  for (const encoding of marked ? [marked] : UNMARKED_ENCODINGS) {
    try {
      const text = new TextDecoder(encoding, { fatal: true, ignoreBOM: false }).decode(bytes)
      return { text, encoding }
    } catch {}
  }
  return undefined
}
