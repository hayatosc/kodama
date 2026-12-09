/**
 * Exhaustive checks of OAuth scope tokens against an oracle that never emits an empty token.
 *
 * @module
 */
import { describe, expect, it } from 'vite-plus/test'
import { oauthScopeTokens, oauthScopeWithinGrant, validOAuthScopeList } from './oauth-http.ts'

/** A token is a maximal run of non-whitespace. A space is a separator, not a token. */
function scopeWords(scope: string): string[] {
  const words: string[] = []
  let current = ''
  for (const character of scope) {
    if (/\s/u.test(character)) {
      if (current.length > 0) words.push(current)
      current = ''
    } else current += character
  }
  if (current.length > 0) words.push(current)
  return words
}

function withinGrant(granted: string, returned: string | undefined): boolean {
  if (returned === undefined) return true
  const allowed = new Set(scopeWords(granted))
  return scopeWords(returned).every((token) => allowed.has(token))
}

describe('OAuth scope tokens', () => {
  const pads = ['', ' ', '  ', '\t', '\n']
  const bodies = ['', 'read', 'write', 'read write', 'write read', 'read  write', 'admin']
  const scopes = new Set<string>()
  for (const lead of pads) {
    for (const body of bodies) {
      for (const trail of pads) scopes.add(`${lead}${body}${trail}`)
    }
  }

  it('drops empty tokens for every surrounding-space combination', () => {
    for (const scope of scopes) expect(oauthScopeTokens(scope)).toEqual(scopeWords(scope))
  })

  it('rejects a challenge scope that contains an empty or illegal token', () => {
    expect(validOAuthScopeList('read write')).toBe(true)
    expect(validOAuthScopeList('read  write')).toBe(false)
    expect(validOAuthScopeList(' read')).toBe(false)
    expect(validOAuthScopeList('read\twrite')).toBe(false)
    expect(validOAuthScopeList('read"write')).toBe(false)
    expect(oauthScopeTokens('read  write')).toEqual(['read', 'write'])
  })

  it('accepts a returned scope only when every token was granted', () => {
    const samples = [undefined, ...scopes]
    for (const granted of scopes)
      for (const returned of samples)
        expect(oauthScopeWithinGrant(granted, returned), `${granted} <- ${returned}`).toBe(
          withinGrant(granted, returned),
        )
  })
})
