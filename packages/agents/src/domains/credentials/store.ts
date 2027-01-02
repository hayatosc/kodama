import type { AuthOperationOptions, Credential } from '@earendil-works/pi-ai'
import { auditStatement } from '../registry/audit.ts'
import type { ManagementDb } from '../registry/db.ts'
import type { AgentCredentialStore } from '../model-catalog/models.ts'
import { runBatch } from '../../shared/reylo.ts'
import { uuidv7 } from '../../shared/uuid.ts'
import { credentialFingerprint, decryptCredential, encryptCredential } from './encryption.ts'
import { recordRefreshFailure } from './health.ts'
import { refreshOAuth } from './oauth-refresh.ts'
import { REFRESH_TIMEOUT_MS, refreshDue } from './chatgpt-refresh.ts'
import {
  claimCredentialLease,
  findProviderCredential,
  listProviderCredentials,
  releaseCredentialLease,
  releaseUnchangedProviderLease,
  updateCredentialApiKeyStatement,
  updateCredentialOAuthStatement,
} from './vault-db.ts'
import type { CredentialRow } from './vault-db.ts'
import { parseCredential } from './vault.ts'
import { managementDb } from '../registry/db.ts'
import { CALLING_STATUSES } from '../registry/lifecycle-rules.ts'
import { agentRowByObjectName } from '../registry/registry.ts'
import type { AgentEnv } from '../../env.ts'

const LEASE_MS = 30_000
const REFRESH_PERSIST_MS = 5_000

type CredentialSelection = { credentialId: string; kind: 'api_key' | 'oauth_subscription' }

export type ObserveCredential = (selection: CredentialSelection) => void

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
                if (
                  current?.type !== 'oauth' ||
                  !refreshDue(current, now(), options?.minOAuthValidityMs)
                )
                  return undefined
                caller?.throwIfAborted()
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
          if (!leaseReleased) await releaseCredentialLease(db, id, leaseId).catch(() => undefined)
        }
      },
      async delete() {
        throw new Error('forbidden: revoke credentials through management RPC')
      },
      async readOpenAIAuth(options) {
        const value = await this.read('openai', options)
        if (value?.type === 'oauth') {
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

export function agentCredentialStore(env: AgentEnv, objectName: () => string) {
  const db = managementDb(env.MANAGEMENT_DB)
  return createCredentialStore(
    db,
    async () => {
      const row = await agentRowByObjectName(db, objectName())
      if (!row) throw new Error('credential_unavailable: agent is not registered')
      if (!CALLING_STATUSES.includes(row.status))
        throw new Error(`credential_unavailable: agent is ${row.status}`)
      return row.agentId
    },
    () => env.CREDENTIAL_KEK_V1,
  )
}
