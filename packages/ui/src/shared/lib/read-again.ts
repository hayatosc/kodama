/**
 * Reading a remote query again where nothing awaits the read.
 *
 * @module
 */

/**
 * Read a query again, from a retry button or a timer. A read that fails stays on the query's
 * `error`, which the page shows, so the rejection itself is not raised.
 *
 * @returns Settles once the read ends, and never rejects.
 */
export function readAgain(query: { refresh: () => Promise<unknown> }): Promise<void> {
  return query.refresh().then(
    () => undefined,
    () => undefined,
  )
}
