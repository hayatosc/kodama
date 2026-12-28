export function comparableText(text: string): string {
  return text.normalize('NFKC').replaceAll(/[^\p{L}\p{N}]+/gu, '')
}

export function containsWords(text: string, words: string): boolean {
  const comparable = comparableText(words)
  return comparable !== '' && comparableText(text).includes(comparable)
}
