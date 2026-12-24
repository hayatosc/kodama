export function handoffRequestBatches(requestIds: readonly string[], size = 20): string[][] {
  const unique = [...new Set(requestIds)]
  const batches: string[][] = []
  for (let index = 0; index < unique.length; index += size) {
    batches.push(unique.slice(index, index + size))
  }
  return batches
}
