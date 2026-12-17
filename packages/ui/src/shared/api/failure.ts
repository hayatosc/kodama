export function reasonOf(failure: unknown): string {
  const body =
    typeof failure === 'object' && failure !== null && 'body' in failure ? failure.body : failure
  if (typeof body === 'object' && body !== null && 'message' in body) return String(body.message)
  return String(failure)
}

export function isServiceRefusal(failure: unknown): boolean {
  return (
    failure instanceof TypeError ||
    (failure instanceof Error &&
      /^[a-z][a-z_]*(?::|$)/.test(failure.message) &&
      !/^mcp_(?:auth_)?outcome_unknown(?::|$)/.test(failure.message))
  )
}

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
