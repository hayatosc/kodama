/** OAuth token lifetimes converted to persistable epoch millisecond deadlines. @module */

/** Reject overflow before JSON serialization can silently turn an invalid deadline into null. */
export function oauthTokenExpiry(
  issuedAt: number,
  expiresIn: number,
  marginMs = 0,
): number | undefined {
  const expiresAt = issuedAt + expiresIn * 1_000 - marginMs
  return Math.abs(expiresAt) <= Number.MAX_SAFE_INTEGER ? expiresAt : undefined
}
