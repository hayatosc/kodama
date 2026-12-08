/** Slicing source text by UTF-16 offsets without splitting surrogate pairs. @module */

/** Keep only complete code points inside the given non-negative, half-open range. */
export function sliceCodePoints(text: string, start: number, end: number): string {
  const splitsPair = (offset: number) => (text.codePointAt(offset - 1) ?? 0) > 0xffff
  return text.slice(splitsPair(start) ? start + 1 : start, splitsPair(end) ? end - 1 : end)
}
