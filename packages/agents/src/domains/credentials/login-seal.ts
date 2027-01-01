/**
 * Sealed subscription-login state. The PKCE verifier and device code travel to the UI encrypted
 * with a key derived from `CREDENTIAL_KEK_V1`, and come back unchanged.
 *
 * @module
 */
export const SEAL_INFO = 'kodama-subscription-login-v1'

export function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

export function fromBase64url(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/')
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0))
}

export function randomValue(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)))
}

async function sealKey(kek: string): Promise<CryptoKey> {
  try {
    const bytes = Uint8Array.from(atob(kek), (character) => character.charCodeAt(0))
    if (bytes.byteLength !== 32) throw new Error('Invalid encryption key')
    const material = await crypto.subtle.importKey('raw', bytes, 'HKDF', false, ['deriveKey'])
    return await crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: new Uint8Array(),
        info: new TextEncoder().encode(SEAL_INFO),
      },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
  } catch {
    throw new Error('credential_unavailable: invalid encryption key')
  }
}

export async function seal(text: string, context: string, kek: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(context) },
    await sealKey(kek),
    new TextEncoder().encode(text),
  )
  const sealed = new Uint8Array(12 + ciphertext.byteLength)
  sealed.set(iv)
  sealed.set(new Uint8Array(ciphertext), 12)
  return base64url(sealed)
}

/** @throws {@link Error} `credential_login: invalid_login` when `sealed` was not sealed here. */
export async function unseal(sealed: string, context: string, kek: string): Promise<string> {
  const key = await sealKey(kek)
  try {
    const bytes = fromBase64url(sealed)
    const plaintext = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: bytes.slice(0, 12),
        additionalData: new TextEncoder().encode(context),
      },
      key,
      bytes.slice(12),
    )
    return new TextDecoder().decode(plaintext)
  } catch {
    throw new Error('credential_login: invalid_login')
  }
}
