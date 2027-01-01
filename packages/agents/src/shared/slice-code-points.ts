export function sliceCodePoints(text: string, start: number, end: number): string {
  const splitsPair = (offset: number) => (text.codePointAt(offset - 1) ?? 0) > 0xffff
  return text.slice(splitsPair(start) ? start + 1 : start, splitsPair(end) ? end - 1 : end)
}
