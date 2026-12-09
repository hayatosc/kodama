/** Local ID token fixtures for the ChatGPT token endpoint contract. @module */

/** TLS-authenticated endpoint fixtures do not need a signing key. */
export function endpointToken(
  nonce: string | null,
  audience: string | null,
  claims: Record<string, unknown> = {},
  alg = 'RS256',
) {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replaceAll('=', '').replaceAll('+', '-').replaceAll('/', '_')
  const now = Math.floor(Date.now() / 1000)
  return `${encode({ alg })}.${encode({ iss: 'https://auth.openai.com', sub: 'subject', aud: audience, nonce, exp: now + 3600, iat: now, ...claims })}.c2ln`
}
