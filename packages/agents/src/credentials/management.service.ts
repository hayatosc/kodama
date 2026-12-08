/**
 * Credential management service with the same caller rules as other management RPC. RPC inputs and
 * results never expose stored envelopes. Revocation commits its state and audit together in D1.
 *
 * @module
 */
import * as v from 'valibot'
import { auditByOpId } from '../control-plane/audit.service.ts'
import { installationId } from '../control-plane/installation.service.ts'
import type { ManagementCall } from '../control-plane/workflows/agents.service.ts'
import type { AgentEnv } from '../env.ts'
import type { CredentialCoverage, ReviewedCredentialRevocation } from '../protocol.ts'
import { isConstraintError } from '../lib/errors.ts'
import { runBatch } from '../lib/reylo.ts'
import { UUID_PATTERN, uuidv7 } from '../lib/uuid.ts'
import { AgentIdSchema, parseInput, ProviderIdSchema, RequestIdSchema } from '../validation.ts'
import { credentialFingerprint } from './encryption.ts'
import { invalidateProvider } from './invalidation.service.ts'
import {
  findCredentialById,
  findProviderCredential,
  insertCredentialStatement,
  listProviderAgents,
  listProviderCredentials,
  registrationAuditStatement,
  revocationAuditStatement,
  revokeCredentialStatement,
  revokeWithCoverage,
} from './vault.repository.ts'
import { credentialMetadata, encryptedCredentialRow } from './vault.service.ts'

/** Keep storage diagnostics (which can contain ciphertext bindings) out of RPC exceptions. */
export async function credentialRpc<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof TypeError) throw new TypeError('Invalid credential operation')
    if (error instanceof Error && /^(forbidden:|credential_)/.test(error.message))
      throw new Error(error.message)
    throw new Error('credential_unavailable: operation failed')
  }
}

/** Omitted by unconditional CLI callers; null means the operator saw an empty provider slot. */
export const ExpectedCredentialIdSchema = v.optional(
  v.nullable(v.pipe(v.string(), v.regex(UUID_PATTERN))),
)

const putSchema = v.strictObject({
  expectedCredentialId: ExpectedCredentialIdSchema,
  kind: v.optional(v.picklist(['api_key', 'oauth_subscription']), 'api_key'),
  requestId: RequestIdSchema,
  provider: ProviderIdSchema,
  secret: v.pipe(v.string(), v.minLength(8), v.maxLength(16384)),
})

/** Register either credential kind atomically with its audit row; secret parsing errors contain no values. */
export async function putCredential(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1'>,
  request: unknown,
) {
  const parsed = v.safeParse(putSchema, request)
  if (!parsed.success) throw new TypeError('Invalid credential registration')
  const input = parsed.output
  const fingerprint = await credentialFingerprint(input.secret, env.CREDENTIAL_KEK_V1)
  const opId = `credential.put:${input.requestId}`
  async function replay() {
    const previous = await auditByOpId(call.db, opId)
    if (!previous) return undefined
    const row = await credentialRow(call, previous.targetId)
    const registered = v.parse(
      v.object({ fingerprint: v.string() }),
      JSON.parse(previous.detailJson),
    )
    if (
      row.kind !== input.kind ||
      row.provider !== input.provider ||
      registered.fingerprint !== fingerprint
    )
      throw new Error('credential_conflict')
    return credentialMetadata(row)
  }
  const previous = await replay()
  if (previous) return previous
  const credentialId = uuidv7(call.now)
  const insert = await encryptedCredentialRow(
    {
      credentialId,
      kind: input.kind,
      provider: input.provider,
      revision: 1,
    },
    input.secret,
    env.CREDENTIAL_KEK_V1,
    call.now,
  )
  await installationId(call.db, call.now)
  for (let attempt = 0; attempt < 3; attempt++) {
    const replaced = await findProviderCredential(call.db, input.provider)
    if (
      input.expectedCredentialId !== undefined &&
      input.expectedCredentialId !== (replaced?.credentialId ?? null)
    ) {
      const previous = await replay()
      if (previous) return previous
      throw new Error('credential_changed')
    }
    // The prepared insert contains ciphertext only. The audit never includes an input object.
    try {
      // Only a winning revoke can authorize an insert whose audit names a replacement.
      // A vacant-slot insert instead relies on the provider’s unique index.
      const batch = await runBatch(call.db, [
        ...(replaced ? [revokeCredentialStatement(call.db, replaced.credentialId, call.now)] : []),
        insertCredentialStatement(call.db, insert, replaced !== undefined),
        registrationAuditStatement(call.db, {
          opId,
          at: call.now,
          source: call.source,
          credentialId,
          detailJson: JSON.stringify({
            kind: input.kind,
            provider: input.provider,
            fingerprint,
            ...(replaced ? { replaces: replaced.credentialId } : {}),
          }),
        }),
      ])
      if (!batch.at(-1)?.meta.changes) {
        const previous = await replay()
        if (previous) return previous
        if (input.expectedCredentialId !== undefined) throw new Error('credential_changed')
        continue
      }
      const row = await findCredentialById(call.db, credentialId)
      if (!row) throw new Error('credential_unavailable: registration failed')
      if (replaced) await invalidateProvider(call, input.provider)
      return credentialMetadata(row)
    } catch (error) {
      if (!isConstraintError(error)) throw error
      const previous = await replay()
      if (previous) return previous
    }
  }
  throw new Error('credential_conflict: concurrent registrations')
}

/**
 * The credential the registration with `requestId` created, if it has run.
 *
 * @throws {@link Error} `credential_login: sign_in_again` when it ran but its credential is gone, so
 *   nothing can be registered under `requestId` again.
 */
export async function registeredCredential(call: ManagementCall, requestId: string) {
  const previous = await auditByOpId(call.db, `credential.put:${requestId}`)
  if (!previous) return undefined
  const row = await findCredentialById(call.db, previous.targetId)
  if (!row || row.purpose !== 'model_provider') throw new Error('credential_login: sign_in_again')
  return credentialMetadata(row)
}

/** List metadata only; envelopes are never part of this result. */
export async function listCredentials(call: ManagementCall) {
  return (await listProviderCredentials(call.db)).map(credentialMetadata)
}

/** Read one credential after authorization, rejecting unknown IDs. */
export async function credentialRow(call: ManagementCall, id: string) {
  if (!UUID_PATTERN.test(id)) throw new TypeError('credentialId must be a lowercase UUID v7')
  const row = await findCredentialById(call.db, id)
  if (!row || row.purpose !== 'model_provider') throw new TypeError('Unknown credential')
  return row
}

/** Show the agents that use the credential's provider before a caller revokes it. */
export async function credentialCoverage(
  call: ManagementCall,
  credentialId: string,
): Promise<CredentialCoverage> {
  const row = await credentialRow(call, credentialId)
  // A revoked credential is no longer its provider's, so revoking it again affects no agent.
  const agents = row.status === 'revoked' ? [] : await listProviderAgents(call.db, row.provider)
  return { credential: credentialMetadata(row), agents: agents.map((agent) => agent.agentId) }
}

async function commitRevocation(
  call: ManagementCall,
  credential: CredentialCoverage['credential'],
  reviewedAgents: readonly string[],
) {
  const { credentialId } = credential
  const [update] = await runBatch(call.db, [
    revokeCredentialStatement(call.db, credentialId, call.now, reviewedAgents),
    revocationAuditStatement(call.db, { credentialId, at: call.now, source: call.source }),
  ])
  if (!update?.meta.changes) return false
  await invalidateProvider(call, credential.provider)
  return true
}

/** Revoke without an impact precondition (CLI); repeating a revocation is a no-op. */
export async function revokeCredential(call: ManagementCall, credentialId: string) {
  const row = await credentialRow(call, credentialId)
  const affectedAgents =
    row.status === 'revoked'
      ? undefined
      : await revokeWithCoverage(call.db, row.provider, {
          credentialId,
          at: call.now,
          source: call.source,
        })
  if (affectedAgents) await invalidateProvider(call, row.provider)
  return { credentialId, status: 'revoked' as const, affectedAgents: affectedAgents ?? [] }
}

/** Only the reviewed agent set authorizes this write. A mismatch returns a new review, not a retry. */
export async function revokeReviewedCredential(
  call: ManagementCall,
  credentialId: string,
  reviewedAgents: string[],
): Promise<ReviewedCredentialRevocation> {
  const agents = parseInput(v.array(AgentIdSchema), reviewedAgents)
  const row = await credentialRow(call, credentialId)
  if (row.status !== 'revoked') {
    if (await commitRevocation(call, credentialMetadata(row), agents))
      return { credentialId, status: 'revoked', affectedAgents: agents }
    const fresh = await credentialCoverage(call, credentialId)
    if (fresh.credential.status !== 'revoked')
      return { credentialId, status: 'coverage_changed', affectedAgents: fresh.agents }
  }
  return { credentialId, status: 'revoked', affectedAgents: [] }
}
