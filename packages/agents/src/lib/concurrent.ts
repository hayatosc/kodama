/** Run `work` over every item, at most `limit` at a time, and return the results in item order. */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = []
  const pending = items.entries()
  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (const [index, item] of pending) results[index] = await work(item)
    }),
  )
  for (const worker of settled) if (worker.status === 'rejected') throw worker.reason
  return results
}
