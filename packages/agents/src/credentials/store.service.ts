/**
 * Pi credential storage service: the single credential of each model provider, an instance-local
 * decrypted cache, and D1 leases for cross-object read-modify-write. No ambient credentials are
 * consulted.
 *
 * @module
 */
import type { AuthOperationOptions, Credential } from '@earendil-works/pi-ai'
import { auditStatement } from '../control-plane/audit.service.ts'
import type { ManagementDb } from '../control-plane/db.ts'
import type { AgentCredentialStore } from '../control-plane/models.ts'
import { runBatch } from '../lib/reylo.ts'
import { uuidv7 } from '../lib/uuid.ts'
import { credentialFingerprint, decryptCredential, encryptCredential } from './encryption.ts'
import { recordRefreshFailure } from './health.service.ts'
import { refreshOAuth } from './oauth-refresh.ts'
import { REFRESH_TIMEOUT_MS, refreshDue } from './refresh.ts'
import {
  claimCredentialLease,
  findProviderCredential,
  listProviderCredentials,
  releaseCredentialLease,
  releaseUnchangedProviderLease,
  updateCredentialApiKeyStatement,
  updateCredentialOAuthStatement,
} from './vault.repository.ts'
import type { CredentialRow } from './vault.repository.ts'
import { parseCredential } from './vault.service.ts'

const LEASE_MS = 30_000
const REFRESH_PERSIST_MS = 5_000

/** Safe identity of the credential actually selected by this invocation. */
type CredentialSelection = { credentialId: string; kind: 'api_key' | 'oauth_subscription' }

/** Persist selection before a secret is released to model authentication. */
export type ObserveCredential = (selection: CredentialSelection) => void

/** Build one object-local store. */
export function createCredentialStore(
  db: ManagementDb,
  agentId: () => Promise<string>,
  kek: () => string,
  now: () => number = Date.now,
) {
  const cache = new Map<string, { revision: number; value: Credential }>()
  let generation = 0
  const invalidate = () => {
    generation += 1
    cache.clear()
  }

  function modelCredential(row: CredentialRow | undefined) {
    if (!row || (row.kind !== 'api_key' && row.kind !== 'oauth_subscription')) return undefined
    return { ...row, kind: row.kind }
  }

  async function selected(provider: string) {
    // Resolving the agent on every read refuses an agent the registry no longer has or no longer
    // lets make external calls.
    await agentId()
    const credential = await findProviderCredential(db, provider)
    if (credential?.status !== 'active') invalidate()
    return modelCredential(credential)
  }

  async function unavailable(provider: string, row?: CredentialRow) {
    if (row?.status === 'needs_reauth') {
      return new Error(`credential_unavailable: ${provider}: needs_reauth`, {
        cause: {
          code: 'credential_unavailable',
          status: row.status,
          provider,
          credentialId: row.credentialId,
          agentId: await agentId(),
        },
      })
    }
    // An agent cannot start on, or move to, a provider without a credential, so its provider has
    // none only once the credential it used is revoked; queued work is refused as on a revocation.
    return new Error(`credential_unavailable: ${provider}: no credential`)
  }

  async function plaintext(row: CredentialRow): Promise<Credential> {
    if (
      row.ciphertext === null ||
      row.iv === null ||
      row.wrappedDek === null ||
      row.wrapIv === null
    ) {
      throw new Error('credential_unavailable: invalid envelope')
    }
    const value = await decryptCredential(
      row,
      {
        ciphertext: row.ciphertext,
        iv: row.iv,
        wrappedDek: row.wrappedDek,
        wrapIv: row.wrapIv,
      },
      kek(),
    )
    return parseCredential(row.kind, value)
  }

  async function acquire(
    provider: string,
    id: string,
    leaseId: string,
    deadline: number,
    signal?: AbortSignal,
  ) {
    for (;;) {
      signal?.throwIfAborted()
      // A waiter must recheck that the credential is still the provider's, not just lease expiry.
      const row = await selected(provider)
      if (row?.status !== 'active') throw await unavailable(provider, row)
      if (row.credentialId !== id)
        throw new Error('credential_unavailable: credential was replaced')
      const current = now()
      const leased = await claimCredentialLease(db, {
        leaseId,
        leaseExpiresAt: current + LEASE_MS,
        credentialId: id,
        now: current,
      })
      const credential = leased?.purpose === 'model_provider' ? modelCredential(leased) : undefined
      if (credential) return credential
      const delay = Math.min(100, deadline - Date.now())
      if (delay <= 0) throw new Error('credential_unavailable: credential is busy')
      await scheduler.wait(delay, { signal })
    }
  }

  function scoped(observe: ObserveCredential): AgentCredentialStore {
    const store: AgentCredentialStore = {
      async read(
        provider: string,
        options?: AuthOperationOptions & { minOAuthValidityMs?: number },
      ): Promise<Credential | undefined> {
        options?.signal?.throwIfAborted()
        const row = await selected(provider)
        if (row?.status !== 'active') throw await unavailable(provider, row)
        observe({ credentialId: row.credentialId, kind: row.kind })
        const cached = cache.get(row.credentialId)
        if (cached && cached.revision !== row.revision) cache.delete(row.credentialId)
        const before = generation
        const value = cached?.revision === row.revision ? cached.value : await plaintext(row)
        if (value.type === 'oauth' && refreshDue(value, now(), options?.minOAuthValidityMs)) {
          cache.delete(row.credentialId)
          const caller = options?.signal
          caller?.throwIfAborted()
          const beforeDispatch = new AbortController()
          const cancel = () => beforeDispatch.abort()
          caller?.addEventListener('abort', cancel, { once: true })
          try {
            const refreshed = await store.modify(
              provider,
              async (current) => {
                // A previous lease holder may already have rotated the token.
                if (
                  current?.type !== 'oauth' ||
                  !refreshDue(current, now(), options?.minOAuthValidityMs)
                )
                  return undefined
                caller?.throwIfAborted()
                // From dispatch through persistence the rotation belongs to the lease, not this read.
                caller?.removeEventListener('abort', cancel)
                return refreshOAuth(provider, current, now)
              },
              { signal: beforeDispatch.signal },
            )
            caller?.throwIfAborted()
            return refreshed
          } finally {
            caller?.removeEventListener('abort', cancel)
          }
        }
        if (before === generation && cached?.revision !== row.revision)
          cache.set(row.credentialId, { revision: row.revision, value })
        options?.signal?.throwIfAborted()
        return structuredClone(value)
      },
      async list() {
        return (await listProviderCredentials(db)).flatMap((row) =>
          row.status === 'active'
            ? [
                {
                  providerId: row.provider,
                  type: row.kind === 'api_key' ? ('api_key' as const) : ('oauth' as const),
                },
              ]
            : [],
        )
      },
      async modify(provider, fn, options) {
        options?.signal?.throwIfAborted()
        const selectedRow = await selected(provider)
        if (selectedRow?.status !== 'active') throw await unavailable(provider, selectedRow)
        const id = selectedRow.credentialId
        const deadline = Date.now() + LEASE_MS
        let leaseId = uuidv7()
        let leased = await acquire(provider, id, leaseId, deadline, options?.signal)
        let refreshing = false
        let leaseReleased = false
        try {
          let current: Credential
          for (;;) {
            observe({ credentialId: leased.credentialId, kind: leased.kind })
            options?.signal?.throwIfAborted()
            current = await plaintext(leased)
            options?.signal?.throwIfAborted()
            // Claim acknowledgement and decryption consume lease time. Never start the callback
            // with too little time to exchange a rotating token and persist its replacement.
            if (
              current.type !== 'oauth' ||
              (leased.leaseExpiresAt ?? 0) > now() + REFRESH_TIMEOUT_MS + REFRESH_PERSIST_MS
            )
              break
            await releaseCredentialLease(db, id, leaseId)
            if (Date.now() >= deadline)
              throw new Error('credential_unavailable: credential is busy')
            leaseId = uuidv7()
            leased = await acquire(provider, id, leaseId, deadline, options?.signal)
          }
          refreshing = leased.kind === 'oauth_subscription'
          const next = await fn(current)
          options?.signal?.throwIfAborted()
          if (next === undefined) {
            refreshing = false
            leaseReleased =
              (await releaseUnchangedProviderLease(db, {
                credentialId: id,
                provider,
                revision: leased.revision,
                leaseId,
                now: now(),
              })) === 1
            if (!leaseReleased)
              throw new Error('credential_unavailable: credential changed during refresh')
            options?.signal?.throwIfAborted()
            return current
          }
          if ((next.type === 'api_key') !== (leased.kind === 'api_key'))
            throw new Error('credential_unavailable: credential kind cannot change')
          const secret = next.type === 'api_key' ? next.key : JSON.stringify(next)
          if (!secret) throw new Error('credential_unavailable: empty credential')
          const value = parseCredential(leased.kind, secret)
          if (
            value.type === 'oauth' &&
            provider !== 'openrouter' &&
            value.refresh.trim().length < 8
          )
            throw new Error('credential_unavailable: invalid credential payload')
          refreshing = false
          const fingerprint = await credentialFingerprint(secret, kek())
          const token = value.type === 'api_key' ? value.key : value.access
          const revision = leased.revision + 1
          const envelope = await encryptCredential({ ...leased, revision }, secret, kek())
          const at = now()
          const last4 = token.length >= 16 ? token.slice(-4) : ''
          const modifyStatement =
            value.type === 'oauth'
              ? updateCredentialOAuthStatement(db, {
                  ciphertext: envelope.ciphertext,
                  iv: envelope.iv,
                  wrappedDek: envelope.wrappedDek,
                  wrapIv: envelope.wrapIv,
                  nextRevision: revision,
                  fingerprint,
                  last4,
                  expiresAt: value.expires,
                  lastRefreshedAt: at,
                  credentialId: id,
                  leaseId,
                  expectedRevision: leased.revision,
                  now: at,
                })
              : updateCredentialApiKeyStatement(db, {
                  ciphertext: envelope.ciphertext,
                  iv: envelope.iv,
                  wrappedDek: envelope.wrappedDek,
                  wrapIv: envelope.wrapIv,
                  nextRevision: revision,
                  fingerprint,
                  last4,
                  credentialId: id,
                  leaseId,
                  expectedRevision: leased.revision,
                  now: at,
                })
          // Record the attempted refresh in the same batch; a losing CAS must not be reported
          // as a completed refresh. The caller retries only after acquiring a fresh lease.
          const [updateResult] = await runBatch(db, [
            modifyStatement,
            auditStatement(db, {
              opId: leaseId,
              at,
              source: 'system',
              action: 'credential.modify.attempt',
              targetKind: 'system',
              targetId: id,
              detail: { kind: leased.kind, provider, fingerprint },
            }),
          ])
          if ((updateResult?.meta.changes ?? 0) === 0)
            throw new Error('credential_unavailable: credential changed during refresh')
          leaseReleased = true
          invalidate()
          return next
        } catch (error) {
          invalidate()
          if (refreshing && !options?.signal?.aborted) {
            const row = await recordRefreshFailure(db, leased, leaseId, now(), error)
            if (row?.status === 'needs_reauth') throw await unavailable(provider, row)
          }
          throw new Error('credential_unavailable: credential modification failed')
        } finally {
          // A failed cleanup may leave a lease until expiry, but cannot replace the operation’s error.
          if (!leaseReleased) await releaseCredentialLease(db, id, leaseId).catch(() => undefined)
        }
      },
      async delete() {
        throw new Error('forbidden: revoke credentials through management RPC')
      },
      async readOpenAIAuth(options) {
        const value = await this.read('openai', options)
        if (value?.type === 'oauth') {
          // A rotation is already committed; never discard it or rotate twice for one request.
          if (
            options.minOAuthValidityMs === undefined
              ? value.expires <= now()
              : refreshDue(value, now(), options.minOAuthValidityMs)
          )
            throw new Error('credential_unavailable: OAuth access token expires too soon')
          return { apiKey: value.access, source: 'OAuth' }
        }
        if (!value?.key) throw new Error('credential_unavailable: empty credential')
        return { apiKey: value.key, source: 'stored credential' }
      },
    }
    return store
  }
  return { store: scoped(() => {}), scoped, invalidate }
}
