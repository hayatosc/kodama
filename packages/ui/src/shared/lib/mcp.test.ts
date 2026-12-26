import { describe, expect, it } from 'vite-plus/test'
import {
  formatMcpRejection,
  formatToolDisplayName,
  isSafeMcpIconDataUrl,
  MCP_SYNC_OUTCOME_WORDS,
  McpOAuthBroadcastSchema,
  McpOAuthCompleteSchema,
  McpOAuthStartSchema,
  mcpFailureWords,
  mcpConnectionStatus,
  mcpServerInitials,
  mcpServerRingClass,
  mcpToolDescription,
  parseMcpCallbackResult,
  parseMcpSyncToolIds,
} from './mcp.js'

const ID = '019abf00-0000-7000-8000-000000000010'
const CRED = '019abf00-0000-7000-8000-000000000020'

describe('mcpConnectionStatus', () => {
  it('requires reconnection only when no active credential is available', () => {
    expect(mcpConnectionStatus([])).toBe('unconnected')
    expect(mcpConnectionStatus([{ status: 'revoked' }])).toBe('unconnected')
    expect(mcpConnectionStatus([{ status: 'revoked' }, { status: 'needs_reauth' }])).toBe(
      'needs_reauth',
    )
    expect(mcpConnectionStatus([{ status: 'needs_reauth' }, { status: 'active' }])).toBe(
      'connected',
    )
  })
})

describe('parseMcpCallbackResult', () => {
  it('accepts closed-set outcomes, discovery states, tx UUIDs, and sync states', () => {
    expect(
      parseMcpCallbackResult(
        new URLSearchParams(`outcome=completed&discovery=discovered&tx=${ID}&sync=synced`),
      ),
    ).toEqual({
      outcome: 'completed',
      discovery: 'discovered',
      transactionId: ID,
      sync: 'synced',
    })
    expect(
      parseMcpCallbackResult(
        new URLSearchParams(`outcome=completed&discovery=discovered&tx=${ID}&sync=partial`),
      ),
    ).toEqual({
      outcome: 'completed',
      discovery: 'discovered',
      transactionId: ID,
      sync: 'partial',
    })
    expect(
      parseMcpCallbackResult(
        new URLSearchParams(`outcome=completed&discovery=discovered&tx=${ID}&sync=disabled`),
      ),
    ).toEqual({
      outcome: 'completed',
      discovery: 'discovered',
      transactionId: ID,
      sync: 'disabled',
    })
    expect(
      parseMcpCallbackResult(
        new URLSearchParams(`outcome=denied&discovery=discovered&tx=${ID}&sync=failed`),
      ),
    ).toEqual({
      outcome: 'denied',
      transactionId: ID,
    })
  })

  it('rejects arbitrary query parameters and falls back safely', () => {
    expect(parseMcpCallbackResult(new URLSearchParams('outcome=hacked&discovery=other'))).toEqual({
      outcome: 'failed',
    })
    expect(
      parseMcpCallbackResult(new URLSearchParams('outcome=completed&discovery=other')),
    ).toEqual({
      outcome: 'completed',
    })
  })
})

describe('mcpToolDescription', () => {
  it('extracts trimmed external description when valid JSON', () => {
    expect(
      mcpToolDescription(JSON.stringify({ name: 'search', description: '  Search issues  ' })),
    ).toBe('Search issues')
    expect(
      mcpToolDescription(JSON.stringify({ name: 'search', description: '   ' })),
    ).toBeUndefined()
    expect(mcpToolDescription('{invalid')).toBeUndefined()
  })
})

describe('MCP RPC schemas', () => {
  it('requires https authorizationUrl on OAuth start', () => {
    expect(() => McpOAuthStartSchema.entries.authorizationUrl).toBeDefined()
    const valid = {
      transactionId: ID,
      authorizationUrl: 'https://auth.example.com/authorize?state=abc',
      expiresAt: 1_800_000_000_000,
      consent: {
        serverId: ID,
        resource: 'https://mcp.example.com/mcp',
        issuer: 'https://auth.example.com',
        clientId: 'https://ui.example.com/oauth/mcp-client.json',
        scope: 'issues:read',
        redirectUri: 'https://ui.example.com/auth/mcp/callback',
      },
    }
    expect(() =>
      McpOAuthStartSchema['~standard'].validate({
        ...valid,
        authorizationUrl: 'javascript:alert(1)',
      }),
    ).not.toThrow()
    const invalidResult = McpOAuthStartSchema['~standard'].validate({
      ...valid,
      authorizationUrl: 'http://auth.example.com/authorize',
    })
    expect('issues' in invalidResult && Boolean(invalidResult.issues)).toBe(true)
  })

  it('accepts completed and denied OAuth complete variants', () => {
    const denied = McpOAuthCompleteSchema['~standard'].validate({
      status: 'denied',
      transactionId: ID,
      serverId: ID,
    })
    expect('value' in denied).toBe(true)
    const completed = McpOAuthCompleteSchema['~standard'].validate({
      status: 'completed',
      transactionId: ID,
      serverId: ID,
      requestId: null,
      credentialId: CRED,
      expiryKnown: true,
    })
    expect('value' in completed).toBe(true)
    const rollingLegacyCompleted = McpOAuthCompleteSchema['~standard'].validate({
      status: 'completed',
      requestId: null,
      credentialId: CRED,
      expiryKnown: true,
    })
    expect('value' in rollingLegacyCompleted).toBe(true)
  })

  it('validates BroadcastChannel completion payloads strictly', () => {
    const valid = McpOAuthBroadcastSchema['~standard'].validate({
      type: 'kodama:mcp-oauth-result',
      transactionId: ID,
      outcome: 'completed',
      discovery: 'discovered',
      sync: 'synced',
    })
    expect('value' in valid).toBe(true)
    const missingTx = McpOAuthBroadcastSchema['~standard'].validate({
      type: 'kodama:mcp-oauth-result',
      outcome: 'completed',
      discovery: 'discovered',
    })
    expect('issues' in missingTx && Boolean(missingTx.issues)).toBe(true)
    const invalid = McpOAuthBroadcastSchema['~standard'].validate({
      type: 'kodama:mcp-oauth-result',
      transactionId: ID,
      outcome: 'unknown',
    })
    expect('issues' in invalid && Boolean(invalid.issues)).toBe(true)
  })
})

describe('MCP icon helpers', () => {
  it('accepts only canonical PNG/JPEG/WebP base64 data URLs and derives deterministic fallbacks', () => {
    expect(isSafeMcpIconDataUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true)
    expect(isSafeMcpIconDataUrl('data:image/webp;base64,UklGRg==')).toBe(true)
    expect(isSafeMcpIconDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false)
    expect(isSafeMcpIconDataUrl('https://evil.example/icon.png')).toBe(false)
    expect(mcpServerInitials('linear', 'https://mcp.linear.app/mcp')).toBe('L')
    expect(mcpServerInitials('', 'https://www.github.com/mcp')).toBe('G')
    expect(mcpServerRingClass('https://mcp.linear.app/mcp')).toMatch(/^border-agent-/)
  })
})

describe('parseMcpSyncToolIds and MCP_SYNC_OUTCOME_WORDS', () => {
  it('distinguishes empty array selections from unset undefined policies', () => {
    expect(parseMcpSyncToolIds(null)).toBeUndefined()
    expect(parseMcpSyncToolIds('[]')).toEqual([])
    expect(parseMcpSyncToolIds(JSON.stringify([ID]))).toEqual([ID])
    expect(parseMcpSyncToolIds('not-json')).toBeUndefined()
    expect(MCP_SYNC_OUTCOME_WORDS.disabled).toBeTruthy()
    expect(MCP_SYNC_OUTCOME_WORDS.partial).toBeTruthy()
    expect(MCP_SYNC_OUTCOME_WORDS.failed).toBeTruthy()
  })
})

describe('mcpFailureWords', () => {
  it('translates coded mcp_* failures and hides unmapped internal errors', () => {
    expect(mcpFailureWords('mcp_discovery_required')).toContain('ツール一覧を取得')
    expect(mcpFailureWords('mcp_ui_origin_invalid')).toContain('OAuth')
    expect(mcpFailureWords('mcp_tool_selection_stale')).toContain('再取得')
    expect(mcpFailureWords('mcp_sync_reconcile_failed')).toContain('整理')
    expect(mcpFailureWords(`mcp_reauth_required:${ID}`)).toContain('再認可')
    expect(mcpFailureWords('mcp_future_error')).toBe('時間をおいてもう一度お試しください。')
    expect(mcpFailureWords('unexpected error')).toBe('時間をおいてもう一度お試しください。')
    expect(mcpFailureWords('サーバー設定を確認してください')).toBe('サーバー設定を確認してください')
  })
})

describe('formatToolDisplayName', () => {
  const hashName = 'mcp_7247a06065503c3b0129_774192c5999b604182bb'

  it('resolves known MCP model names to server and remote tool names', () => {
    expect(
      formatToolDisplayName(hashName, {
        [hashName]: { serverName: 'Linear', remoteName: 'search_issues' },
      }),
    ).toBe('Linear / search_issues')
  })

  it.each([
    'search\u3164issues',
    'search\u200bissues',
    'ｓｅａｒｃｈ　ｉｓｓｕｅｓ',
    'search\nissues',
  ])('shows the look-alike name %j in one plain form', (remoteName) => {
    expect(
      formatToolDisplayName(hashName, { [hashName]: { serverName: 'Linear', remoteName } }),
    ).toBe('Linear / search issues')
  })

  it('hides unknown hashed MCP model names behind a generic label', () => {
    expect(formatToolDisplayName(hashName)).toBe('MCP ツール')
    expect(formatToolDisplayName(hashName, {})).toBe('MCP ツール')
  })

  it('uses Japanese actions for built-in tools', () => {
    expect(formatToolDisplayName('web_search')).toBe('ウェブ検索')
    expect(formatToolDisplayName('mcp_registration')).toBe('外部連携の登録')
  })
})

describe('formatMcpRejection', () => {
  it('maps known rejection codes and hides unknown raw codes', () => {
    expect(formatMcpRejection('unsupported_definition')).toBe('非対応の定義')
    expect(formatMcpRejection('some_internal_code')).toBe('非対応')
  })
})
