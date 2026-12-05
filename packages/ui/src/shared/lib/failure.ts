/**
 * What the UI says about a failed call.
 *
 * @module
 */

/**
 * Why a call failed, as the server put it. A remote command throws an `HttpError`, which is not
 * an `Error` and keeps the message in its `body`; a query's `error` is that body itself.
 */
export function reasonOf(failure: unknown): string {
  const body =
    typeof failure === 'object' && failure !== null && 'body' in failure ? failure.body : failure
  if (typeof body === 'object' && body !== null && 'message' in body) return String(body.message)
  return String(failure)
}
