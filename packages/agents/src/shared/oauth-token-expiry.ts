export function oauthTokenExpiry(
  issuedAt: number,
  expiresIn: number,
  marginMs = 0,
): number | undefined {
  const expiresAt = issuedAt + expiresIn * 1_000 - marginMs
  return Math.abs(expiresAt) <= Number.MAX_SAFE_INTEGER ? expiresAt : undefined
}
