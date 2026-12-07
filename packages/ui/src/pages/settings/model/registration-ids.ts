/** Replay identity for an API key registration whose result is not yet known. @module */

/** Keep retry IDs across form remounts without keeping the provider key itself. */
export function createRegistrationIds() {
  const pending = new Map<string, string>()
  return async (provider: string, secret: string) => {
    const bytes = new TextEncoder().encode(JSON.stringify([provider.trim(), secret.trim()]))
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).join(',')
    const requestId = pending.get(digest) ?? crypto.randomUUID()
    pending.set(digest, requestId)
    return {
      requestId,
      done() {
        if (pending.get(digest) === requestId) pending.delete(digest)
      },
    }
  }
}
