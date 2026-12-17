export function readAgain(query: { refresh: () => Promise<unknown> }): Promise<void> {
  return query.refresh().then(
    () => undefined,
    () => undefined,
  )
}
