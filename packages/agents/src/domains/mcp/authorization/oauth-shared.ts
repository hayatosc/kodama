import * as v from 'valibot'
import { mcpClientSchema } from './oauth-http.ts'

export function randomSecret() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '')
}

export async function digest(value: string) {
  return btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
    ),
  )
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '')
}

export const bindingSchema = v.strictObject({
  endpoint: v.string(),
  resource: v.string(),
  issuer: v.string(),
  responseIssuerRequired: v.boolean(),
  authorizationEndpoint: v.string(),
  tokenEndpoint: v.string(),
  revocationEndpoint: v.optional(v.string()),
  scope: v.string(),
  client: mcpClientSchema,
  clientSecretId: v.optional(v.string()),
})

export function json(value: string): unknown {
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed
  } catch {
    throw new Error('mcp_auth_binding_invalid')
  }
}
