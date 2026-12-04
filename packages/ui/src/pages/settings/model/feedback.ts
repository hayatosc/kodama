/**
 * How an admin command reports back: a toast when it succeeds, and one with the server's reason
 * when it does not.
 *
 * @module
 */

import { toast } from '#shared/ui/toast/index.js'

/**
 * The reason of a failure, as the server gave it: a command throws an error with a `body`, while
 * a query's `error` is that body itself.
 */
export function reasonOf(failure: unknown): string {
  const body =
    typeof failure === 'object' && failure !== null && 'body' in failure ? failure.body : failure
  if (typeof body === 'object' && body !== null && 'message' in body) return String(body.message)
  return String(failure)
}

/**
 * Run a command and toast its outcome.
 *
 * @returns The command's result, or `undefined` when it failed.
 */
export async function report<T>(
  titles: { done: string; failed: string },
  action: () => Promise<T>,
): Promise<T | undefined> {
  let result: T
  try {
    result = await action()
  } catch (failure) {
    toast(titles.failed, { description: reasonOf(failure), variant: 'destructive' })
    return undefined
  }
  toast(titles.done, { variant: 'success', duration: 4000 })
  return result
}

/**
 * Read a query again from a retry button. A read that fails again stays on the query's `error`,
 * which the failed-read row shows with its button, so the rejection itself is not raised.
 *
 * @returns Settles once the read ends, and never rejects.
 */
export function readAgain(query: { refresh: () => Promise<unknown> }): Promise<void> {
  return query.refresh().then(
    () => undefined,
    () => undefined,
  )
}
