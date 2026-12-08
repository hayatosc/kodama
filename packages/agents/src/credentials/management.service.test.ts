/** Registered callers, write-only registration that replaces a provider's credential, and atomic D1 revocation. @module */
import { env, exports } from 'cloudflare:workers'
import { expect, it, vi } from 'vite-plus/test'
import { findAuditByOpId } from '../control-plane/audit.repository.ts'
import { defaultAgentSettings } from '../control-plane/config.ts'
import { managementDb } from '../control-plane/db.ts'
import { createAgentModels } from '../control-plane/models.ts'
import { uuidv7 } from '../lib/uuid.ts'
import { newAgentId } from '../testing/management.ts'
import {
  listAllAuditLog,
  listAllCredentials,
  listAuditByAction,
  listAuditByTarget,
  updateAgentStatus,
  updateCredentialHealthFields,
  updateCredentialLease,
} from '../testing/test-db.repository.ts'
import { credentialFingerprint } from './encryption.ts'
import {
  credentialCoverage,
  credentialRow,
  putCredential,
  revokeCredential,
  revokeReviewedCredential,
} from './management.service.ts'
import { findCredentialById } from './vault.repository.ts'

const db = managementDb(env.MANAGEMENT_DB)

function caller() {
  return {
    call: {
      db,
      env,
      models: createAgentModels(),
      now: Date.now(),
      source: 'operator' as const,
    },
  }
}

it('returns only metadata through RPC and records a secret-free registration audit', async () => {
  const request = { requestId: uuidv7(), provider: 'openai', secret: 'sk-credential-test-123456' }
  const result = await exports.default.putCredential(request)
  expect(result.last4).toBe('3456')
  expect(result.fingerprint).toBe(
    await credentialFingerprint(request.secret, env.CREDENTIAL_KEK_V1),
  )
  expect(result).not.toHaveProperty('ciphertext')
  expect(result).not.toHaveProperty('wrappedDek')
  expect(await exports.default.putCredential(request)).toEqual(result)
  expect(JSON.stringify(await exports.default.listCredentials())).not.toContain(request.secret)
  const row = await findCredentialById(db, result.credentialId)
  expect(JSON.stringify(row)).not.toContain(request.secret)
  const audits = await listAuditByTarget(db, { targetId: result.credentialId })
  expect(audits).toHaveLength(1)
  expect(audits[0]?.detailJson).toContain(result.fingerprint)
  expect(JSON.stringify(audits)).not.toContain(request.secret)
})

it('lists credential health from metadata without decrypting the envelope', async () => {
  const value = await exports.default.putCredential({
    requestId: uuidv7(),
    provider: 'openai',
    kind: 'oauth_subscription',
    secret: JSON.stringify({
      type: 'oauth',
      access: 'access12',
      refresh: 'refresh1',
      expires: 9000,
      clientId: 'issued-client',
      scopes: ['chatgpt.tokens.use.direct'],
    }),
  })
  expect(value).toMatchObject({
    expiresAt: 9000,
    lastUsedAt: null,
    lastRefreshedAt: null,
    refreshFailures: 0,
  })
  await updateCredentialHealthFields(db, {
    credentialId: value.credentialId,
    ciphertext: 'unreadable-envelope',
    wrappedDek: 'unreadable-envelope',
    lastUsedAt: 1000,
    lastRefreshedAt: 2000,
    refreshFailures: 2,
    lastRefreshFailureAt: 3000,
    lastRefreshFailureCategory: 'transient',
  })
  const metadata = (await exports.default.listCredentials()).find(
    (entry) => entry.credentialId === value.credentialId,
  )
  expect(metadata).toMatchObject({
    status: 'active',
    expiresAt: 9000,
    lastUsedAt: 1000,
    lastRefreshedAt: 2000,
    refreshFailures: 2,
    lastRefreshFailureAt: 3000,
    lastRefreshFailureCategory: 'transient',
  })
  expect(JSON.stringify(metadata)).not.toMatch(
    /unreadable-envelope|access12|refresh1|ciphertext|wrappedDek/,
  )
})

it('replays credential-shaped request IDs without changing their identity', async () => {
  const { call } = caller()
  const before = await listAllCredentials(db)
  const audits = await listAllAuditLog(db)
  const requestId = `sk-${'x'.repeat(32)}`
  const input = { requestId, provider: 'openai', secret: 'safe-test-key' }
  const first = await putCredential(call, env, input)
  expect(await putCredential(call, env, input)).toEqual(first)
  expect(await listAllCredentials(db)).toHaveLength(before.length + 1)
  expect(await listAllAuditLog(db)).toHaveLength(audits.length + 1)
})

it('replays identical concurrent registrations without extra credentials or audits', async () => {
  const { call } = caller()
  const input = { requestId: uuidv7(), provider: 'openai', secret: 'concurrent-secret-key' }
  const before = await listAllCredentials(db)
  const audits = await listAuditByAction(db, { action: 'credential.put' })
  const [first, second] = await Promise.all([
    putCredential(call, env, input),
    putCredential(call, env, input),
  ])
  expect(second).toEqual(first)
  expect(await listAllCredentials(db)).toHaveLength(before.length + 1)
  expect(await listAuditByAction(db, { action: 'credential.put' })).toHaveLength(audits.length + 1)
})

it('reports a credential conflict for concurrent reuse with different content', async () => {
  const { call } = caller()
  const input = { requestId: uuidv7(), provider: 'openai', secret: 'concurrent-secret-key' }
  const before = await listAllCredentials(db)
  const results = await Promise.allSettled([
    putCredential(call, env, input),
    putCredential(call, env, { ...input, secret: 'different-secret-key' }),
  ])
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
  const failed = results.find((result) => result.status === 'rejected')
  if (failed?.status !== 'rejected') throw new Error('Expected rejected retry')
  expect(String(failed.reason)).toContain('credential_conflict')
  expect(await listAllCredentials(db)).toHaveLength(before.length + 1)
})

it('names credential IDs in validation errors', async () => {
  const { call } = caller()
  await expect(credentialRow(call, 'invalid')).rejects.toThrow(
    'credentialId must be a lowercase UUID v7',
  )
  await expect(credentialRow(call, uuidv7())).rejects.toThrow('Unknown credential')
})

it('replaces the provider credential and leaves other providers alone', async () => {
  const { call } = caller()
  // Seeding registers the test credentials, so it must not run after this test's own.
  const agentId = await newAgentId()
  const other = await putCredential(call, env, {
    requestId: uuidv7(),
    provider: 'xai',
    secret: 'xai-untouched-test-key',
  })
  const first = await putCredential(call, env, {
    requestId: uuidv7(),
    provider: 'openai',
    secret: 'sk-replaced-test-key',
  })
  const requestId = uuidv7()
  const second = await putCredential(call, env, {
    requestId,
    provider: 'openai',
    kind: 'oauth_subscription',
    secret: JSON.stringify({
      type: 'oauth',
      access: 'replacing-access',
      refresh: 'replacing-refresh',
      clientId: 'issued-client',
      scopes: ['chatgpt.tokens.use.direct'],
      expires: Date.now() + 60_000,
    }),
  })
  expect(await findCredentialById(db, first.credentialId)).toMatchObject({
    status: 'revoked',
    ciphertext: null,
  })
  expect(await findCredentialById(db, second.credentialId)).toMatchObject({ status: 'active' })
  expect(await findCredentialById(db, other.credentialId)).toMatchObject({ status: 'active' })
  const audit = await findAuditByOpId(db, `credential.put:${requestId}`)
  expect(audit?.detailJson ?? '').toContain(first.credentialId)
  expect((await credentialCoverage(call, second.credentialId)).agents).toContain(agentId)
  expect((await credentialCoverage(call, first.credentialId)).agents).toEqual([])
})

it.each([
  { provider: 'openai', clientId: ' ', scopes: ['chatgpt.tokens.use.direct'] },
  { provider: 'anthropic', clientId: 'issued-client', scopes: ['chatgpt.tokens.use.direct'] },
  { provider: 'openai', clientId: 'issued-client', scopes: undefined },
  { provider: 'openai', clientId: 'issued-client', scopes: ['openid'] },
])(
  'rejects an unusable subscription without replacing the $provider key',
  async ({ provider, clientId, scopes }) => {
    const { call } = caller()
    const key = await putCredential(call, env, {
      requestId: uuidv7(),
      provider,
      secret: 'previous-provider-key',
    })
    await expect(
      putCredential(call, env, {
        requestId: uuidv7(),
        provider,
        kind: 'oauth_subscription',
        secret: JSON.stringify({
          type: 'oauth',
          access: 'access-token',
          refresh: 'refresh-token',
          expires: call.now,
          clientId,
          scopes,
        }),
      }),
    ).rejects.toThrow(TypeError)
    expect(await credentialRow(call, key.credentialId)).toMatchObject({ status: 'active' })
  },
)

it('omits replaces when a concurrent revocation vacates the slot before registration commits', async () => {
  const { call } = caller()
  const provider = 'race-revoke'
  const first = await putCredential(call, env, {
    requestId: uuidv7(),
    provider,
    secret: 'first-key-fixture',
  })
  const batch = db.batch.bind(db)
  vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
    await revokeCredential(call, first.credentialId)
    return batch(statements)
  })
  const request = { requestId: uuidv7(), provider, secret: 'next-key-fixture' }
  const next = await putCredential(call, env, request)
  expect(await putCredential(call, env, request)).toEqual(next)
  const audit = await findAuditByOpId(db, `credential.put:${request.requestId}`)
  expect(audit?.targetId).toBe(next.credentialId)
  expect(JSON.parse(audit?.detailJson ?? 'null')).toEqual({
    kind: 'api_key',
    provider,
    fingerprint: next.fingerprint,
  })
})

it('records the credential each concurrent registration actually replaced', async () => {
  const { call } = caller()
  const provider = `race-${uuidv7().slice(-12)}`
  const registrations = ['a', 'b', 'c'].map((name) => ({
    requestId: uuidv7(),
    provider,
    secret: `race-test-key-${name}`,
  }))
  const rows = await Promise.all(registrations.map((input) => putCredential(call, env, input)))
  const stored = (await listAllCredentials(db)).filter((row) => row.provider === provider)
  expect(stored.filter((row) => row.status !== 'revoked')).toHaveLength(1)
  const replaced = await Promise.all(
    registrations.map(async ({ requestId }) => {
      const audit = await findAuditByOpId(db, `credential.put:${requestId}`)
      const detail: unknown = JSON.parse(audit?.detailJson ?? '{}')
      return typeof detail === 'object' && detail !== null && 'replaces' in detail
        ? detail.replaces
        : undefined
    }),
  )
  // The registrations form one chain: each replaced credential was replaced exactly once, and only
  // the first registration replaced nothing.
  expect(replaced.filter((id) => id === undefined)).toHaveLength(1)
  const ids = rows.map((row) => row.credentialId)
  const replacedIds = replaced.filter((id) => id !== undefined)
  expect(new Set(replacedIds).size).toBe(replacedIds.length)
  for (const id of replacedIds) expect(ids).toContain(id)
  const active = stored.find((row) => row.status !== 'revoked')
  expect(replacedIds).not.toContain(active?.credentialId)
})

it('uses the private operator boundary and does not echo invalid secret inputs', async () => {
  const { call } = caller()
  expect(await exports.default.listCredentials()).toBeInstanceOf(Array)
  await expect(putCredential(call, env, { secret: 'sk-sensitive-input' })).rejects.toThrow(
    'Invalid credential registration',
  )
})

it('shares subscription credentials across trusted installation calls without user scopes', async () => {
  const first = caller()
  const second = caller()
  const registered = await putCredential(first.call, env, {
    requestId: uuidv7(),
    kind: 'oauth_subscription',
    provider: 'openai',
    secret: JSON.stringify({
      type: 'oauth',
      access: 'access-token',
      refresh: 'refresh-token',
      clientId: 'issued-client',
      scopes: ['chatgpt.tokens.use.direct'],
      expires: Date.now() + 60_000,
    }),
  })
  expect(JSON.stringify(registered)).not.toContain('access-token')
  expect((await credentialCoverage(second.call, registered.credentialId)).credential).toMatchObject(
    {
      credentialId: registered.credentialId,
      kind: 'oauth_subscription',
    },
  )
})

it('preserves the first revocation and one audit for concurrent retries', async () => {
  const { call } = caller()
  const credential = await putCredential(call, env, {
    requestId: uuidv7(),
    provider: 'openai',
    secret: 'sk-concurrent-test-1234',
  })
  const { agents } = await credentialCoverage(call, credential.credentialId)
  const results = await Promise.all([
    revokeCredential(call, credential.credentialId),
    revokeCredential({ ...call, now: call.now + 1000 }, credential.credentialId),
  ])
  expect(results.map((result) => result.affectedAgents)).toEqual(
    expect.arrayContaining([[], agents]),
  )
  const row = await findCredentialById(db, credential.credentialId)
  expect([call.now, call.now + 1000]).toContain(row?.revokedAt)
  await revokeCredential({ ...call, now: call.now + 2000 }, credential.credentialId)
  expect(await findCredentialById(db, credential.credentialId)).toEqual(row)
  expect(await findAuditByOpId(db, `credential.revoke:${credential.credentialId}`)).toBeDefined()
})

it.each(['api_key', 'oauth_subscription'] as const)(
  'revokes %s, clears its envelope and lease, and preserves state on retry',
  async (kind) => {
    const { call } = caller()
    const credential = await putCredential(call, env, {
      requestId: uuidv7(),
      provider: 'openai',
      kind,
      secret:
        kind === 'api_key'
          ? 'sk-revocation-key-1234'
          : JSON.stringify({
              type: 'oauth',
              access: 'access-test',
              refresh: 'refresh-test',
              clientId: 'issued-client',
              scopes: ['chatgpt.tokens.use.direct'],
              expires: Date.now() + 60000,
            }),
    })
    await updateCredentialLease(db, {
      credentialId: credential.credentialId,
      leaseId: 'in-flight-refresh',
      leaseExpiresAt: call.now + 30000,
    })
    const coverage = await credentialCoverage(call, credential.credentialId)
    expect(await revokeCredential(call, credential.credentialId)).toEqual({
      credentialId: credential.credentialId,
      status: 'revoked',
      affectedAgents: coverage.agents,
    })
    const row = await findCredentialById(db, credential.credentialId)
    expect(row).toMatchObject({
      status: 'revoked',
      ciphertext: null,
      iv: null,
      wrappedDek: null,
      wrapIv: null,
      leaseId: null,
      leaseExpiresAt: null,
      revokedAt: call.now,
    })
    await revokeCredential({ ...call, now: call.now + 1000 }, credential.credentialId)
    expect(await findCredentialById(db, credential.credentialId)).toEqual(row)
    expect(await listAuditByTarget(db, { targetId: credential.credentialId })).toHaveLength(2)
  },
)

it('refuses a reviewed revocation when agent identities swap immediately before its D1 batch', async () => {
  const { call } = caller()
  const provider = 'xai'
  const settings = defaultAgentSettings(env)
  settings.model = { provider, modelId: 'test-model' }
  const first = await newAgentId(uuidv7(), settings)
  const second = await newAgentId(uuidv7(), settings)
  const unchanged = await newAgentId(uuidv7(), settings)
  await updateAgentStatus(db, { agentId: second, status: 'deleting' })
  const { credentialId } = await putCredential(call, env, {
    requestId: uuidv7(),
    provider,
    secret: 'review-test-fixture',
  })
  const reviewed = (await credentialCoverage(call, credentialId)).agents
  expect(reviewed).toEqual(expect.arrayContaining([first, unchanged]))
  expect(reviewed).not.toContain(second)
  const before = await findCredentialById(db, credentialId)
  const batch = db.batch.bind(db)
  vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
    await updateAgentStatus(db, { agentId: first, status: 'deleting' })
    await updateAgentStatus(db, { agentId: second, status: 'active' })
    return batch(statements)
  })
  const current = reviewed.map((id) => (id === first ? second : id)).sort()
  expect(await revokeReviewedCredential(call, credentialId, reviewed)).toEqual({
    credentialId,
    status: 'coverage_changed',
    affectedAgents: current,
  })
  expect(await findCredentialById(db, credentialId)).toEqual(before)
  expect(await findAuditByOpId(db, `credential.revoke:${credentialId}`)).toBeUndefined()
  expect(
    await exports.default.revokeReviewedCredential(credentialId, current.toReversed()),
  ).toMatchObject({ status: 'revoked' })
  const after = await findCredentialById(db, credentialId)
  expect(after).toMatchObject({ status: 'revoked', ciphertext: null })
  expect(await exports.default.revokeReviewedCredential(credentialId, reviewed)).toEqual({
    credentialId,
    status: 'revoked',
    affectedAgents: [],
  })
  expect(await findCredentialById(db, credentialId)).toEqual(after)
  expect(await listAuditByTarget(db, { targetId: credentialId })).toHaveLength(2)
})

it('reports unconditional revocation coverage from the batch that erased the credential', async () => {
  const { call } = caller()
  const provider = 'xai'
  const settings = defaultAgentSettings(env)
  settings.model = { provider, modelId: 'test-model' }
  const first = await newAgentId(uuidv7(), settings)
  const second = await newAgentId(uuidv7(), settings)
  await updateAgentStatus(db, { agentId: second, status: 'deleting' })
  const { credentialId } = await putCredential(call, env, {
    requestId: uuidv7(),
    provider,
    secret: 'cli-review-fixture',
  })
  const before = (await credentialCoverage(call, credentialId)).agents
  expect(before).toContain(first)
  expect(before).not.toContain(second)
  const batch = db.batch.bind(db)
  vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
    await updateAgentStatus(db, { agentId: first, status: 'deleting' })
    await updateAgentStatus(db, { agentId: second, status: 'active' })
    return batch(statements)
  })
  expect(await revokeCredential(call, credentialId)).toMatchObject({
    affectedAgents: before.map((id) => (id === first ? second : id)).sort(),
  })
  expect(await revokeCredential(call, credentialId)).toMatchObject({ affectedAgents: [] })
  expect(await listAuditByTarget(db, { targetId: credentialId })).toHaveLength(2)
})

it('returns committed revocation coverage even when invalidation recipients cannot be read', async () => {
  const { call } = caller()
  const agentId = await newAgentId()
  const { credentialId } = await putCredential(call, env, {
    requestId: uuidv7(),
    provider: 'openai',
    secret: 'notification-test-fixture',
  })
  const { agents } = await credentialCoverage(call, credentialId)
  expect(agents).toContain(agentId)
  vi.spyOn(db, 'batch').mockRejectedValueOnce(new Error('mutation failed'))
  await expect(revokeCredential(call, credentialId)).rejects.toThrow('mutation failed')
  expect(await findCredentialById(db, credentialId)).toMatchObject({ status: 'active' })

  const batch = db.batch.bind(db)
  vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
    const result = await batch(statements)
    vi.spyOn(db, 'prepare').mockImplementationOnce(() => {
      throw new Error('recipient lookup failed')
    })
    return result
  })
  expect(await revokeCredential(call, credentialId)).toEqual({
    credentialId,
    status: 'revoked',
    affectedAgents: agents,
  })
  expect(await findCredentialById(db, credentialId)).toMatchObject({ status: 'revoked' })
})

it('admits a reviewed add or replacement only against the same identity at write time', async () => {
  const { call } = caller()
  const provider = 'review-test'
  const add = {
    requestId: uuidv7(),
    provider,
    secret: 'reviewed-add-fixture',
    expectedCredentialId: null,
  }
  const first = await putCredential(call, env, add)
  const replace = { ...add, requestId: uuidv7(), expectedCredentialId: first.credentialId }
  const next = await putCredential(call, env, replace)
  expect((await putCredential(call, env, add)).status).toBe('revoked')
  expect(await putCredential(call, env, replace)).toEqual(next)
  await expect(putCredential(call, env, { ...add, requestId: uuidv7() })).rejects.toThrow(
    'credential_changed',
  )
  const stale = { ...replace, requestId: uuidv7(), expectedCredentialId: next.credentialId }
  const batch = db.batch.bind(db)
  vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
    await putCredential(call, env, { requestId: uuidv7(), provider, secret: 'other-cli-fixture' })
    return batch(statements)
  })
  await expect(putCredential(call, env, stale)).rejects.toThrow('credential_changed')
  expect(await findAuditByOpId(db, `credential.put:${stale.requestId}`)).toBeUndefined()
  const rows = (await listAllCredentials(db)).filter((row) => row.provider === provider)
  expect(rows).toHaveLength(3)
  expect(rows.filter((row) => row.status === 'active')).toHaveLength(1)
  const current = rows.find((row) => row.status === 'active')
  if (!current) throw new Error('Expected CLI credential')
  vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
    await revokeCredential(call, current.credentialId)
    return batch(statements)
  })
  await expect(
    putCredential(call, env, { ...stale, expectedCredentialId: current.credentialId }),
  ).rejects.toThrow('credential_changed')
  expect(await findAuditByOpId(db, `credential.put:${stale.requestId}`)).toBeUndefined()
  expect((await listAllCredentials(db)).filter((row) => row.provider === provider)).toHaveLength(3)
})
