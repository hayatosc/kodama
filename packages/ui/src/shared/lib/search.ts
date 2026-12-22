export function searchKey(text: string): string {
  return text.normalize('NFKC').trim().toLowerCase()
}
