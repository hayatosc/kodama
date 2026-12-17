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

/**
 * Whether an `AgentService` RPC failure is a decision against the call: it rejects invalid input
 * with a `TypeError` and a refused state change with a coded message (`version_conflict: …`).
 * Anything else, such as a dropped binding or a storage error, leaves the outcome unknown.
 */
export function isServiceRefusal(failure: unknown): boolean {
  return (
    failure instanceof TypeError ||
    (failure instanceof Error &&
      /^[a-z][a-z_]*(?::|$)/.test(failure.message) &&
      !/^mcp_(?:auth_)?outcome_unknown(?::|$)/.test(failure.message))
  )
}

/**
 * Whether a remote command was refused, so nothing it asked for happened. Only a 4xx says so; a
 * 5xx or a failed request may have arrived after the change was stored.
 */
export function isRefused(failure: unknown): boolean {
  return (
    typeof failure === 'object' &&
    failure !== null &&
    'status' in failure &&
    typeof failure.status === 'number' &&
    failure.status >= 400 &&
    failure.status < 500
  )
}
