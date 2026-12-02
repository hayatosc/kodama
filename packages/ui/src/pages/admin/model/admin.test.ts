import { describe, expect, it } from 'vite-plus/test'
import {
  confirms,
  defaultCredentials,
  defaultUsageRange,
  formatTime,
  formatUsd,
  movesOf,
  reauthCommand,
  usageLabel,
} from './admin.js'
import type { CredentialMetadata } from '@kodama/agents/protocol'

describe('movesOf', () => {
  it('offers the moves each state allows, and none for dedicated or deleted agents', () => {
    expect(movesOf({ kind: 'working', status: 'active' })).toEqual(['pause', 'archive', 'delete'])
    expect(movesOf({ kind: 'working', status: 'paused' })).toEqual(['resume', 'archive', 'delete'])
    expect(movesOf({ kind: 'working', status: 'pausing' })).toEqual(['resume'])
    expect(movesOf({ kind: 'working', status: 'archived' })).toEqual(['restore', 'delete'])
    expect(movesOf({ kind: 'working', status: 'deleting' })).toEqual([])
    expect(movesOf({ kind: 'dedicated', status: 'active' })).toEqual([])
    expect(confirms('delete')).toBe(true)
    expect(confirms('pause')).toBe(false)
  })
})

function credential(change: Partial<CredentialMetadata>): CredentialMetadata {
  return {
    credentialId: 'c',
    kind: 'api_key',
    provider: 'openai',
    status: 'active',
    revision: 1,
    fingerprint: 'f',
    last4: '1234',
    createdAt: 0,
    lastUsedAt: null,
    expiresAt: null,
    lastRefreshedAt: null,
    refreshFailures: 0,
    lastRefreshFailureAt: null,
    lastRefreshFailureCategory: null,
    ...change,
  }
}

describe('credentials', () => {
  it('picks the newest active credential per provider', () => {
    expect(
      defaultCredentials([
        credential({ credentialId: 'old', createdAt: 1 }),
        credential({ credentialId: 'new', createdAt: 2 }),
        credential({ credentialId: 'revoked', createdAt: 3, status: 'revoked' }),
        credential({ credentialId: 'x', provider: 'xai' }),
      ]),
    ).toEqual({ openai: 'new', xai: 'x' })
    expect(reauthCommand({ provider: 'openai' })).toBe(
      'pnpm agent credentials login --provider openai',
    )
  })
})

describe('formatting', () => {
  it('writes times, amounts, ranges, and usage keys', () => {
    expect(formatTime(null)).toBe('—')
    expect(formatTime(new Date(2026, 11, 2, 9, 5).getTime())).toBe('2026-12-02 09:05')
    expect(formatUsd(1.234)).toBe('$1.23')
    expect(formatUsd(0.0012)).toBe('$0.0012')
    expect(defaultUsageRange(new Date(Date.UTC(2026, 11, 2, 12)))).toEqual({
      from: '2026-11-03',
      to: '2026-12-03',
    })
    const names = new Map([['agent-1', 'Kodama']])
    expect(usageLabel({ key: '["agent-1"]' }, names)).toBe('Kodama')
    expect(usageLabel({ key: '["2026-12-01",null]' }, names)).toBe('2026-12-01 / （なし）')
    expect(usageLabel({ key: 'raw' }, names)).toBe('raw')
  })
})
