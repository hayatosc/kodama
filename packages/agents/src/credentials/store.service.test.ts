/** Provider resolution, live revocation and replacement, and lease-protected modifications. @module */
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { createAgentModels } from '../control-plane/models.ts'
import { managementDb } from '../control-plane/db.ts'
import { runBatch } from '../lib/reylo.ts'
import { uuidv7 } from '../lib/uuid.ts'
import { credentialCall } from '../testing/credentials.ts'
import { newAgentId } from '../testing/management.ts'
import {
  listAuditByTarget,
  updateClearCredentialEnvelope,
  updateCredentialCiphertext,
  updateCredentialLease,
  updateCredentialStatus,
  updateLeasedCredentialFields,
} from '../testing/test-db.repository.ts'
import { credentialFingerprint } from './encryption.ts'
import { putCredential, revokeCredential } from './management.service.ts'
import { createCredentialStore } from './store.service.ts'
import * as vaultRepository from './vault.repository.ts'
import {
  findCredentialById,
  insertCredentialStatement,
  revokeProviderCredentialsStatement,
} from './vault.repository.ts'
import { encryptedCredentialRow } from './vault.service.ts'

const db = managementDb(env.MANAGEMENT_DB)
const kek = () => env.CREDENTIAL_KEK_V1

afterEach(() => vi.restoreAllMocks())

async function fixture(kind: 'api_key' | 'oauth_subscription' = 'api_key') {
  const agentId = await newAgentId()
  const primary = uuidv7()
  const row = await encryptedCredentialRow(
    { credentialId: primary, kind, provider: 'openai', revision: 1 },
    kind === 'api_key'
      ? 'sk-primary-test-key'
      : JSON.stringify({
          type: 'oauth',
          access: 'access-token',
          refresh: 'refresh-token',
          expires: 600_000,
          clientId: 'issued-client',
          scopes: ['chatgpt.tokens.use.direct'],
        }),
    kek(),
    Date.now(),
  )
  await runBatch(db, [
    revokeProviderCredentialsStatement(db, 'openai', Date.now()),
    insertCredentialStatement(db, row),
  ])
  let now = 1000
  const open = () =>
    createCredentialStore(
      db,
      async () => agentId,
      kek,
      () => now,
    )
  return {
    ...open(),
    open,
    primary,
    agentId,
    advance: (milliseconds: number) => {
      now += milliseconds
    },
  }
}

it('rejects a warm cached credential immediately after D1 revocation without a journal', async () => {
  const { store, primary } = await fixture()
  expect(await store.read('openai')).toEqual({ type: 'api_key', key: 'sk-primary-test-key' })
  await revokeCredential(credentialCall(), primary)
  // This standalone store receives no object invalidation push; live D1 status is authoritative.
  await expect(store.read('openai')).rejects.toThrow('credential_unavailable')
})

it('resolves only the provider credential and checks status even with a warm cache and no invalidation push', async () => {
  const { store, primary } = await fixture()
  expect(await store.read('openai')).toEqual({ type: 'api_key', key: 'sk-primary-test-key' })
  await expect(store.read('anthropic')).rejects.toThrow('credential_unavailable')
  await updateCredentialStatus(db, { credentialId: primary, status: 'needs_reauth' })
  await expect(store.read('openai')).rejects.toThrow('credential_unavailable')
  expect(await store.list()).not.toContainEqual(expect.objectContaining({ providerId: 'openai' }))
  await updateCredentialStatus(db, { credentialId: primary, status: 'active' })
  expect(await store.list()).toContainEqual({ providerId: 'openai', type: 'api_key' })
  await updateClearCredentialEnvelope(db, { credentialId: primary, status: 'revoked' })
  await expect(store.read('openai')).rejects.toThrow('credential_unavailable')
})

describe('OAuth resolution', () => {
  it.each([undefined, 'next-refresh-token'])(
    'authenticates a short-lived subscription with exactly one exchange (rotation: %s)',
    async (refreshToken) => {
      const { store, advance, primary } = await fixture('oauth_subscription')
      advance(600_000)
      vi.spyOn(Date, 'now').mockReturnValue(601_000)
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
        Response.json({
          access_token: 'short-lived-fixture',
          token_type: 'Bearer',
          expires_in: 420,
          ...(refreshToken ? { refresh_token: refreshToken } : {}),
        }),
      )
      const models = createAgentModels(store)
      await expect(models.getAuth('openai')).resolves.toMatchObject({
        source: 'OAuth',
        auth: { apiKey: 'short-lived-fixture' },
      })
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(await findCredentialById(db, primary)).toMatchObject({
        status: 'active',
        revision: 2,
        expiresAt: 841_000,
        leaseId: null,
      })
      // Inspect the stored result under the lease without initiating another refresh.
      await store.modify('openai', async (current) => {
        expect(current).toMatchObject({ refresh: refreshToken ?? 'refresh-token' })
        return undefined
      })
    },
  )

  it('retains rotation when the caller explicitly needs a longer-lived access token', async () => {
    const { store, primary } = await fixture('oauth_subscription')
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        access_token: 'short-lived-fixture',
        refresh_token: 'next-refresh-token',
        token_type: 'Bearer',
        expires_in: 420,
      }),
    )
    await expect(
      createAgentModels(store).getAuth('openai', { minOAuthValidityMs: 600_000 }),
    ).rejects.toThrow('OAuth access token expires too soon')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(await findCredentialById(db, primary)).toMatchObject({ status: 'active', revision: 2 })
  })

  it.each([undefined, 'refresh1'])(
    'refreshes an expired cached subscription and persists refresh token %s',
    async (refreshToken) => {
      const { store, advance, primary, open } = await fixture('oauth_subscription')
      expect(await store.read('openai')).toMatchObject({ access: 'access-token' })
      advance(600_000)
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        const request = new Request(url, init)
        expect(request.url).toBe('https://auth.openai.com/api/accounts/oauth/token')
        expect(request.method).toBe('POST')
        const body = new URLSearchParams(await request.text())
        expect(body.get('refresh_token')).toBe('refresh-token')
        expect(body.get('client_id')).toBe('issued-client')
        expect(body.get('resource')).toBe('https://api.openai.com/v1')
        const row = await findCredentialById(db, primary)
        expect(row?.leaseId).toEqual(expect.any(String))
        return Response.json({
          access_token: 'access12',
          token_type: 'Bearer',
          ...(refreshToken ? { refresh_token: refreshToken } : {}),
          expires_in: 3600,
        })
      })
      const release = vi
        .spyOn(vaultRepository, 'releaseCredentialLease')
        .mockRejectedValue(new Error('cleanup failed'))
      const value = await store.read('openai')
      expect(release).not.toHaveBeenCalled()
      expect(value).toEqual({
        type: 'oauth',
        access: 'access12',
        refresh: refreshToken ?? 'refresh-token',
        expires: 4_021_000,
        clientId: 'issued-client',
        scopes: ['chatgpt.tokens.use.direct'],
      })
      expect(await open().store.read('openai')).toEqual(value)
      expect(fetch).toHaveBeenCalledTimes(1)
      const row = await findCredentialById(db, primary)
      expect(row).toMatchObject({
        revision: 2,
        status: 'active',
        leaseId: null,
        leaseExpiresAt: null,
        expiresAt: 4_021_000,
        lastRefreshedAt: 601_000,
        refreshFailures: 0,
      })
      expect(row?.last4).toBe('')
      expect(await listAuditByTarget(db, { targetId: primary })).toHaveLength(1)
    },
  )

  it.each([false, true])(
    'reacquires a late OAuth lease before dispatch (another holder refreshed: %s)',
    async (superseded) => {
      const { store, open, primary, advance } = await fixture('oauth_subscription')
      advance(600_000)
      const claim = vaultRepository.claimCredentialLease
      const claims = vi
        .spyOn(vaultRepository, 'claimCredentialLease')
        .mockImplementationOnce(async (...args) => {
          const leased = await claim(...args)
          advance(superseded ? 30_001 : 20_000)
          if (superseded) await open().store.read('openai')
          return leased
        })
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        const row = await findCredentialById(db, primary)
        expect(row?.leaseExpiresAt).toBe(601_000 + (superseded ? 30_001 : 20_000) + 30_000)
        return Response.json({
          access_token: 'refreshed-access',
          token_type: 'Bearer',
          expires_in: 3600,
        })
      })
      await expect(store.read('openai')).resolves.toMatchObject({ access: 'refreshed-access' })
      expect(claims).toHaveBeenCalledTimes(superseded ? 3 : 2)
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(await findCredentialById(db, primary)).toMatchObject({ revision: 2, leaseId: null })
    },
  )

  it('honors cancellation under the lease before dispatching a refresh', async () => {
    const { scoped, advance, primary } = await fixture('oauth_subscription')
    advance(600_000)
    const caller = new AbortController()
    let selections = 0
    const store = scoped(() => {
      if (++selections === 2) caller.abort()
    })
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected dispatch'))
    await expect(store.read('openai', { signal: caller.signal })).rejects.toThrow()
    expect(selections).toBe(2)
    expect(fetch).not.toHaveBeenCalled()
    expect(await findCredentialById(db, primary)).toMatchObject({
      status: 'active',
      revision: 1,
      leaseId: null,
      refreshFailures: 0,
    })
  })

  it.each(['active', 'revoked', 'lost lease'] as const)(
    'finishes a dispatched rotation despite caller cancellation under the existing CAS: %s',
    async (outcome) => {
      const { store, open, advance, primary } = await fixture('oauth_subscription')
      advance(600_000)
      const caller = new AbortController()
      const dispatched = Promise.withResolvers<AbortSignal>()
      const response = Promise.withResolvers<Response>()
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        if (!init?.signal) throw new Error('Missing refresh timeout')
        dispatched.resolve(init.signal)
        return response.promise
      })
      const rejected = expect(store.read('openai', { signal: caller.signal })).rejects.toThrow()
      const signal = await dispatched.promise
      caller.abort()
      try {
        expect(signal.aborted).toBe(false)
        expect((await findCredentialById(db, primary))?.leaseId).toEqual(expect.any(String))
        if (outcome === 'revoked') await revokeCredential(credentialCall(), primary)
        if (outcome === 'lost lease')
          await updateCredentialLease(db, {
            credentialId: primary,
            leaseId: 'replacement-holder',
            leaseExpiresAt: 900_000,
          })
      } finally {
        response.resolve(
          Response.json({
            access_token: 'rotated-access',
            refresh_token: 'rotated-refresh',
            token_type: 'Bearer',
            expires_in: 3600,
          }),
        )
        await rejected
      }
      const row = await findCredentialById(db, primary)
      if (outcome === 'active') {
        expect(row).toMatchObject({
          status: 'active',
          revision: 2,
          leaseId: null,
          refreshFailures: 0,
        })
        await expect(open().store.read('openai')).resolves.toMatchObject({
          access: 'rotated-access',
          refresh: 'rotated-refresh',
        })
      } else if (outcome === 'revoked') {
        expect(row).toMatchObject({ status: 'revoked', ciphertext: null, leaseId: null })
      } else {
        expect(row).toMatchObject({ status: 'active', revision: 1, leaseId: 'replacement-holder' })
      }
      expect(fetch).toHaveBeenCalledTimes(1)
    },
  )

  it('serializes concurrent expired reads and refreshes only once', async () => {
    const { store, open, advance, primary } = await fixture('oauth_subscription')
    advance(600_000)
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      started.resolve()
      await release.promise
      return Response.json({
        access_token: 'refreshed-access',
        token_type: 'Bearer',
        refresh_token: 'rotated-refresh',
        expires_in: 3600,
      })
    })
    const first = store.read('openai')
    await started.promise
    const waiting = Promise.withResolvers<void>()
    const wait = scheduler.wait.bind(scheduler)
    vi.spyOn(scheduler, 'wait').mockImplementation((delay, options) => {
      waiting.resolve()
      return wait(delay, options)
    })
    const second = open().store.read('openai')
    await waiting.promise
    release.resolve()
    expect(await first).toMatchObject({ access: 'refreshed-access', refresh: 'rotated-refresh' })
    expect(await second).toEqual(await first)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(await findCredentialById(db, primary)).toMatchObject({
      revision: 2,
      leaseId: null,
    })
  })

  it('preserves the structured refresh rejection if lease cleanup fails', async () => {
    const { store, advance, primary, agentId } = await fixture('oauth_subscription')
    advance(600_000)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ error: 'invalid_grant' }, { status: 400 }),
    )
    const release = vi
      .spyOn(vaultRepository, 'releaseCredentialLease')
      .mockRejectedValue(new Error('cleanup failed'))
    await expect(store.read('openai')).rejects.toMatchObject({
      message: 'credential_unavailable: openai: needs_reauth',
      cause: {
        code: 'credential_unavailable',
        status: 'needs_reauth',
        provider: 'openai',
        credentialId: primary,
        agentId,
      },
    })
    expect(release).toHaveBeenCalledOnce()
    expect(await findCredentialById(db, primary)).toMatchObject({
      status: 'needs_reauth',
      revision: 1,
      refreshFailures: 1,
    })
  })

  // RFC 6749 §5.2 plus OpenAI's documented refresh codes, in both response shapes.
  it.each([
    ...[
      'invalid_request',
      'invalid_client',
      'invalid_grant',
      'unauthorized_client',
      'unsupported_grant_type',
      'invalid_scope',
      'invalid_refresh_token',
      'token_expired',
      'refresh_token_expired',
      'refresh_token_invalidated',
      'refresh_token_reused',
    ].flatMap((code) => [
      { code, status: 400, error: code },
      { code, status: 400, error: { code, message: 'secret-provider-detail' } },
    ]),
    { code: 'invalid_client', status: 401, error: 'invalid_client' },
    { code: 'refresh_token_reused', status: 403, error: { code: 'refresh_token_reused' } },
  ])(
    'records needs_reauth on HTTP $status / $code, with structured identity and no alternate key',
    async ({ status, error }) => {
      const { store, advance, primary, open, agentId } = await fixture('oauth_subscription')
      advance(600_000)
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        Response.json(
          {
            error,
            error_description: 'secret-provider-detail',
          },
          { status },
        ),
      )
      const failure = {
        message: 'credential_unavailable: openai: needs_reauth',
        cause: {
          code: 'credential_unavailable',
          status: 'needs_reauth',
          provider: 'openai',
          credentialId: primary,
          agentId,
        },
      }
      await expect(store.read('openai')).rejects.toMatchObject(failure)
      await expect(open().store.read('openai')).rejects.toMatchObject(failure)
      await expect(store.read('openai')).rejects.toMatchObject(failure)
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(await store.list()).not.toContainEqual(
        expect.objectContaining({ providerId: 'openai' }),
      )
      expect(await findCredentialById(db, primary)).toMatchObject({
        status: 'needs_reauth',
        revision: 1,
        leaseId: null,
        leaseExpiresAt: null,
        refreshFailures: 1,
        lastRefreshFailureAt: 601_000,
        lastRefreshFailureCategory: 'rejected',
        lastRefreshedAt: null,
      })
      const audit = await listAuditByTarget(db, { targetId: primary })
      expect(audit).toHaveLength(1)
      expect(audit[0]).toMatchObject({ source: 'system', action: 'credential.needs_reauth' })
      expect(JSON.stringify(audit)).not.toMatch(/secret-provider-detail|refresh-token|access-token/)
    },
  )

  it.each(['success', 'rejection'] as const)(
    'does not commit refresh %s after losing its lease',
    async (outcome) => {
      const { store, advance, primary } = await fixture('oauth_subscription')
      advance(600_000)
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        await updateCredentialLease(db, {
          credentialId: primary,
          leaseId: 'replacement-holder',
          leaseExpiresAt: 900_000,
        })
        return outcome === 'success'
          ? Response.json({
              access_token: 'must-not-persist',
              token_type: 'Bearer',
              expires_in: 3600,
            })
          : Response.json({ error: 'invalid_grant' }, { status: 400 })
      })
      await expect(store.read('openai')).rejects.toThrow('credential_unavailable')
      expect(await findCredentialById(db, primary)).toMatchObject({
        status: 'active',
        revision: 1,
        leaseId: 'replacement-holder',
        lastRefreshedAt: null,
        refreshFailures: 0,
        lastRefreshFailureAt: null,
      })
      const audit = await listAuditByTarget(db, { targetId: primary })
      expect(audit.some((row) => row.action === 'credential.needs_reauth')).toBe(false)
    },
  )

  it('does not commit rejection after its lease expires', async () => {
    const { store, advance, primary } = await fixture('oauth_subscription')
    advance(600_000)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      advance(30_001)
      return Response.json({ error: 'invalid_grant' }, { status: 400 })
    })
    await expect(store.read('openai')).rejects.toThrow('credential_unavailable')
    expect(await findCredentialById(db, primary)).toMatchObject({
      status: 'active',
      revision: 1,
      leaseId: null,
      lastRefreshedAt: null,
      refreshFailures: 0,
      lastRefreshFailureAt: null,
    })
    expect(await listAuditByTarget(db, { targetId: primary })).toEqual([])
  })

  it('records invalid JSON in a successful refresh as malformed in health and audit', async () => {
    const { store, advance, primary } = await fixture('oauth_subscription')
    advance(600_000)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('secret-invalid-json', { status: 200 }),
    )
    await expect(store.read('openai')).rejects.toThrow('credential_unavailable')
    expect(await findCredentialById(db, primary)).toMatchObject({
      status: 'active',
      revision: 1,
      refreshFailures: 1,
      lastRefreshFailureCategory: 'malformed',
    })
    const audit = await listAuditByTarget(db, { targetId: primary })
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ action: 'credential.refresh.failed', source: 'system' })
    expect(JSON.parse(audit[0]?.detailJson ?? '{}')).toMatchObject({ category: 'malformed' })
    expect(JSON.stringify(audit)).not.toContain('secret-invalid-json')
  })

  it.each([0, 302, 400, 403, 429, 500, 503])(
    'preserves credentials on network (0) or non-terminal HTTP %s failure for a later retry',
    async (status) => {
      const { store, advance, primary } = await fixture('oauth_subscription')
      advance(600_000)
      const before = await findCredentialById(db, primary)
      const fetch = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementationOnce(async () => {
          if (status === 0) throw new Error('secret-provider-detail')
          const code = status === 400 || status === 403 ? 'unknown_error' : 'invalid_client'
          return Response.json({ error: code }, { status })
        })
        .mockResolvedValueOnce(
          Response.json({ access_token: 'retried-access', token_type: 'Bearer', expires_in: 3600 }),
        )
      await expect(store.read('openai')).rejects.toThrow('credential_unavailable')
      expect(await findCredentialById(db, primary)).toEqual({
        ...before,
        refreshFailures: 1,
        lastRefreshFailureAt: 601_000,
        lastRefreshFailureCategory: 'transient',
      })
      const failures = await listAuditByTarget(db, { targetId: primary })
      expect(failures).toHaveLength(1)
      expect(failures[0]).toMatchObject({ action: 'credential.refresh.failed', source: 'system' })
      expect(JSON.stringify(failures)).not.toContain('secret-provider-detail')
      expect(await store.read('openai')).toMatchObject({ access: 'retried-access' })
      expect(await findCredentialById(db, primary)).toMatchObject({
        refreshFailures: 0,
        lastRefreshedAt: 601_000,
        expiresAt: 4_021_000,
        lastRefreshFailureCategory: 'transient',
      })
      expect(fetch).toHaveBeenCalledTimes(2)
    },
  )
})

it('retains decrypted values until invalidation or a fresh object instance', async () => {
  const { store, primary, advance, invalidate, open } = await fixture()
  await store.read('openai')
  await updateCredentialCiphertext(db, { credentialId: primary, ciphertext: btoa('broken') })
  expect(await store.read('openai')).toEqual({ type: 'api_key', key: 'sk-primary-test-key' })
  advance(24 * 60 * 60 * 1000)
  expect(await store.read('openai')).toEqual({ type: 'api_key', key: 'sk-primary-test-key' })
  await expect(open().store.read('openai')).rejects.toThrow('credential_unavailable')
  invalidate()
  await expect(store.read('openai')).rejects.toThrow('credential_unavailable')
})

it('reads a replacing credential while the replaced one is still cached', async () => {
  const { store, primary } = await fixture()
  await store.read('openai')
  await putCredential(credentialCall(), env, {
    requestId: uuidv7(),
    provider: 'openai',
    secret: 'sk-replacing-test-key',
  })
  await updateCredentialCiphertext(db, { credentialId: primary, ciphertext: btoa('broken') })
  expect(await store.read('openai')).toEqual({ type: 'api_key', key: 'sk-replacing-test-key' })
})

it('serializes refresh across independent stores and reads the freshly committed value', async () => {
  const { store, open } = await fixture('oauth_subscription')
  const second = open().store
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let refreshes = 0
  const first = store.modify('openai', async () => {
    refreshes += 1
    started.resolve()
    await release.promise
    return { type: 'oauth', access: 'new-access', refresh: 'new-refresh', expires: 9000 }
  })
  await started.promise
  const waiting = Promise.withResolvers<void>()
  const wait = scheduler.wait.bind(scheduler)
  const waitSpy = vi.spyOn(scheduler, 'wait').mockImplementation((delay, options) => {
    waiting.resolve()
    return wait(delay, options)
  })
  const next = second.modify('openai', async (current) => {
    expect(current).toMatchObject({ access: 'new-access' })
    return undefined
  })
  const result = next.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  )
  try {
    expect(await Promise.race([waiting.promise.then(() => true), result.then(() => false)])).toBe(
      true,
    )
  } finally {
    waitSpy.mockRestore()
    release.resolve()
  }
  await first
  expect(await result).toMatchObject({ value: { access: 'new-access' } })
  expect(refreshes).toBe(1)
})

it('cancels a waiting modifier without releasing the current holder lease', async () => {
  const { store, open, primary } = await fixture()
  await store.modify('openai', async () => {
    const second = open().store
    await expect(
      second.modify(
        'openai',
        async () => {
          throw new Error('Cancelled callback must not run')
        },
        { signal: AbortSignal.timeout(10) },
      ),
    ).rejects.toThrow()
    const row = await findCredentialById(db, primary)
    expect(row?.leaseId).toEqual(expect.any(String))
    return undefined
  })
  const row = await findCredentialById(db, primary)
  expect(row?.leaseId).toBeNull()
})

it('releases the lease on failure without leaking callback errors', async () => {
  const { store, primary } = await fixture()
  const release = vi
    .spyOn(vaultRepository, 'releaseCredentialLease')
    .mockRejectedValue(new Error('cleanup failed'))
  await store.modify('openai', async (current) => {
    expect(current).toEqual({ type: 'api_key', key: 'sk-primary-test-key' })
    const held = await findCredentialById(db, primary)
    expect(held?.leaseId).toEqual(expect.any(String))
    expect(held?.leaseExpiresAt).toBeGreaterThan(1000)
    return { type: 'api_key', key: 'sk-modified-test-key' }
  })
  expect(release).not.toHaveBeenCalled()
  release.mockRestore()
  expect(await store.read('openai')).toEqual({ type: 'api_key', key: 'sk-modified-test-key' })
  expect(await findCredentialById(db, primary)).toMatchObject({
    leaseId: null,
    leaseExpiresAt: null,
    revision: 2,
  })
  await expect(
    store.modify('openai', async () => {
      throw new Error('sk-secret-error')
    }),
  ).rejects.toThrow('credential modification failed')
  const row = await findCredentialById(db, primary)
  expect(row?.revision).toBe(2)
  expect(row?.leaseId).toBeNull()
  expect(row?.leaseExpiresAt).toBeNull()
  await expect(store.delete('openai')).rejects.toThrow('forbidden:')
})

it.each(['access', 'refresh'] as const)(
  'rejects an empty OAuth %s without committing refresh',
  async (field) => {
    const { store, primary } = await fixture('oauth_subscription')
    await expect(
      store.modify('openai', async () => ({
        type: 'oauth',
        access: '12345678',
        refresh: '87654321',
        expires: 3000,
        [field]: '',
      })),
    ).rejects.toThrow('credential modification failed')
    expect(await findCredentialById(db, primary)).toMatchObject({
      revision: 1,
      leaseId: null,
      refreshFailures: 1,
      lastRefreshFailureCategory: 'malformed',
    })
    expect(await listAuditByTarget(db, { targetId: primary })).toMatchObject([
      { action: 'credential.refresh.failed', source: 'system' },
    ])
  },
)

it('keeps modified credential metadata keyed and masks short OAuth tokens', async () => {
  const { store, primary } = await fixture('oauth_subscription')
  const next = { type: 'oauth' as const, access: 'access12', refresh: 'refresh1', expires: 3000 }
  await store.modify('openai', async () => next)
  const fingerprint = await credentialFingerprint(JSON.stringify(next), kek())
  const row = await findCredentialById(db, primary)
  expect(row).toMatchObject({ fingerprint, last4: '' })
  const audit = await listAuditByTarget(db, { targetId: primary })
  expect(audit).toHaveLength(1)
  expect(audit[0]?.detailJson).toContain(fingerprint)
})

it('reclaims an expired lease and clears both lease fields after modification', async () => {
  const { store, primary } = await fixture()
  await updateCredentialLease(db, {
    credentialId: primary,
    leaseId: 'stopped-worker',
    leaseExpiresAt: 999,
  })
  await store.modify('openai', async () => {
    const held = await findCredentialById(db, primary)
    expect(held?.leaseId).toEqual(expect.any(String))
    expect(held?.leaseId).not.toBe('stopped-worker')
    expect(held?.leaseExpiresAt).toBeGreaterThan(1000)
    return { type: 'api_key', key: 'sk-recovered-key' }
  })
  expect(await store.read('openai')).toEqual({ type: 'api_key', key: 'sk-recovered-key' })
  expect(await findCredentialById(db, primary)).toMatchObject({
    leaseId: null,
    leaseExpiresAt: null,
  })
})

it.each(['replacement', 'no-change'])(
  'rejects a %s modification after callback revocation',
  async (mode) => {
    const { store, primary } = await fixture()
    await expect(
      store.modify('openai', async () => {
        await revokeCredential(credentialCall(), primary)
        return mode === 'replacement'
          ? { type: 'api_key', key: 'sk-must-not-be-written' }
          : undefined
      }),
    ).rejects.toThrow('credential modification failed')
    const row = await findCredentialById(db, primary)
    expect(row).toMatchObject({
      status: 'revoked',
      ciphertext: null,
      iv: null,
      wrappedDek: null,
      wrapIv: null,
      leaseId: null,
      leaseExpiresAt: null,
    })
  },
)

it.each(['cancel', 'replace', 'revision', 'lease', 'expiry', 'status'])(
  'does not release the old plaintext after a no-change callback: %s',
  async (change) => {
    const { store, primary, advance } = await fixture()
    const controller = new AbortController()
    await expect(
      store.modify(
        'openai',
        async () => {
          if (change === 'cancel') controller.abort()
          else if (change === 'replace')
            await putCredential(credentialCall(), env, {
              requestId: uuidv7(),
              provider: 'openai',
              secret: 'fixture-replacement',
            })
          else if (change === 'expiry') advance(30_000)
          else {
            const row = await findCredentialById(db, primary)
            if (!row?.leaseId) throw new Error('Missing fixture lease')
            await updateLeasedCredentialFields(db, {
              credentialId: primary,
              revision: row.revision + (change === 'revision' ? 1 : 0),
              leaseExpiresAt: row.leaseExpiresAt,
              leaseId: change === 'lease' ? 'fixture-new-holder' : row.leaseId,
              status: change === 'status' ? 'needs_reauth' : row.status,
            })
          }
          return undefined
        },
        { signal: controller.signal },
      ),
    ).rejects.toThrow('credential modification failed')
    expect((await findCredentialById(db, primary))?.leaseId).toBe(
      change === 'lease' ? 'fixture-new-holder' : null,
    )
  },
)
