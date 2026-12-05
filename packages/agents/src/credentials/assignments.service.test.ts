/** Assignment and unassignment keep grants, versions, and reverse indexes together. @module */
import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { expect, it, vi } from 'vite-plus/test'
import { Agent } from '../agent/agent.ts'
import { managementDb } from '../control-plane/db.ts'
import { findAgentById } from '../control-plane/registry.repository.ts'
import { versionRow } from '../control-plane/versions.service.ts'
import { uuidv7 } from '../lib/uuid.ts'
import { credentialCall } from '../testing/credentials.ts'
import { newAgentId } from '../testing/management.ts'
import {
  listAllAgentCredentialRefs,
  listAllAgents,
  updateCredentialStatus,
} from '../testing/test-db.repository.ts'
import { assignCredential, replaceCredential } from './assignments.service.ts'
import { findCredentialGrant } from './grants.repository.ts'
import { putCredential } from './management.service.ts'
import { recordSubscriptionAccount } from './subscription-login.repository.ts'

/** Record `credentials` as signed in to one account, as signing in again needs. */
async function sameAccount(...credentials: { credentialId: string }[]): Promise<void> {
  const accountRef = `account-${uuidv7()}`
  for (const { credentialId } of credentials)
    await recordSubscriptionAccount(credentialCall().db, {
      credentialId,
      clientId: 'issued-client',
      accountRef,
    })
}

it('pushes the committed version even when credential invalidation rejects', async () => {
  const agentId = await newAgentId()
  const call = credentialCall()
  const credential = await putCredential(call, env, {
    requestId: uuidv7(),
    provider: 'openai',
    secret: 'sk-independent-push',
  })
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const invalidation = vi
    .fn<Agent['invalidateCredentials']>()
    .mockRejectedValue(new Error('invalidation unavailable'))
  try {
    await runInDurableObject(env.AGENTS.getByName(agentId), () => {
      vi.spyOn(Agent.prototype, 'invalidateCredentials').mockImplementation(invalidation)
    })
    await assignCredential(call, credential.credentialId, agentId)
    const row = await findAgentById(call.db, agentId)
    expect(row?.appliedVersion).toBe(row?.currentVersion)
    expect(error).toHaveBeenCalled()
    expect(invalidation).toHaveBeenCalledOnce()
  } finally {
    await runInDurableObject(env.AGENTS.getByName(agentId), () => {
      vi.restoreAllMocks()
    })
    error.mockRestore()
  }
})

it('assigns all agents and unassigns one without revoking the shared key', async () => {
  const db = managementDb(env.MANAGEMENT_DB)
  await exports.default.seed()
  const registered = (await listAllAgents(db))[0]
  if (!registered) throw new Error('Missing registered agent')
  const credential = await exports.default.putCredential({
    requestId: uuidv7(),
    provider: 'openai',
    secret: 'sk-assignment-test-1234',
  })
  const all = await exports.default.assignCredential(credential.credentialId, 'all')
  expect(all.agents.length).toBeGreaterThanOrEqual(2)
  const first = all.agents[0]
  if (!first) throw new Error('Missing seeded agent')
  expect(
    (await listAllAgentCredentialRefs(db)).filter(
      (ref) => ref.credentialId === credential.credentialId,
    ),
  ).toHaveLength(all.agents.length)
  const before = await findAgentById(db, first.agentId)
  expect(before?.appliedVersion).toBe(before?.currentVersion)
  const assigned = await exports.default.credentialCoverage(credential.credentialId)
  expect(assigned.references.find((ref) => ref.agentId === first.agentId)).toEqual({
    agentId: first.agentId,
    credentialId: credential.credentialId,
    provider: 'openai',
    version: before?.currentVersion,
  })
  await exports.default.unassignCredential(credential.credentialId, first.agentId)
  const after = await findAgentById(db, first.agentId)
  expect(after?.currentVersion).toBe((before?.currentVersion ?? 0) + 1)
  expect(after?.appliedVersion).toBe(after?.currentVersion)
  expect(await findCredentialGrant(db, credential.credentialId, first.agentId)).toBeUndefined()
  const coverage = await exports.default.credentialCoverage(credential.credentialId)
  expect(coverage.credential.status).toBe('active')
  expect(coverage.agents).toHaveLength(all.agents.length - 1)
  expect(coverage.references.some((ref) => ref.agentId === first.agentId)).toBe(false)
})

it('unassigns a revoked credential from the agents that still select it', async () => {
  const db = managementDb(env.MANAGEMENT_DB)
  await exports.default.seed()
  const registered = (await listAllAgents(db)).find((row) => row.kind === 'working')
  if (!registered) throw new Error('Missing working agent')
  const credential = await exports.default.putCredential({
    requestId: uuidv7(),
    provider: 'openai',
    secret: 'sk-revoked-unassign-1234',
  })
  await exports.default.assignCredential(credential.credentialId, registered.agentId)
  await exports.default.revokeCredential(credential.credentialId)
  const revoked = await exports.default.credentialCoverage(credential.credentialId)
  expect(revoked.credential.status).toBe('revoked')
  expect(revoked.references.some((ref) => ref.agentId === registered.agentId)).toBe(true)

  await exports.default.unassignCredential(credential.credentialId, registered.agentId)
  const after = await exports.default.credentialCoverage(credential.credentialId)
  expect(after.references.some((ref) => ref.agentId === registered.agentId)).toBe(false)
  expect(await findCredentialGrant(db, credential.credentialId, registered.agentId)).toBeUndefined()
})

it('moves an agent off a replaced credential only while it still selects it at commit', async () => {
  const call = credentialCall()
  const key = (name: string) =>
    putCredential(call, env, { requestId: uuidv7(), provider: 'openai', secret: `sk-${name}-1234` })
  const [old, renewed, chosen] = [await key('old'), await key('renewed'), await key('chosen')]
  await sameAccount(old, renewed)
  const selection = async (agentId: string) => {
    const row = await findAgentById(call.db, agentId)
    const version = await versionRow(call.db, agentId, row?.currentVersion ?? 0)
    const settings: unknown = JSON.parse(version?.settingsJson ?? '{}')
    return settings
  }

  const moving = await newAgentId()
  await assignCredential(call, old.credentialId, moving)
  expect(await replaceCredential(call, renewed.credentialId, moving, old.credentialId)).toEqual({
    moved: true,
  })
  expect(await selection(moving)).toMatchObject({
    credentials: { primary: { openai: renewed.credentialId } },
  })

  // The operator picks another credential after the login read who selected the old one.
  const racing = await newAgentId()
  await assignCredential(call, old.credentialId, racing)
  let first = true
  const real = call.db
  const held = new Proxy(real, {
    get(target, key) {
      if (key === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          if (first) {
            first = false
            await assignCredential(call, chosen.credentialId, racing)
          }
          return target.batch(statements)
        }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  expect(
    await replaceCredential({ ...call, db: held }, renewed.credentialId, racing, old.credentialId),
  ).toEqual({ moved: false })
  expect(await selection(racing)).toMatchObject({
    credentials: { primary: { openai: chosen.credentialId } },
  })
  expect(await findCredentialGrant(call.db, renewed.credentialId, racing)).toBeUndefined()
})

it('keeps an agent on its credential when the replacement was revoked after the read', async () => {
  const call = credentialCall()
  const key = (name: string) =>
    putCredential(call, env, { requestId: uuidv7(), provider: 'openai', secret: `sk-${name}-1234` })
  const [old, renewed] = [await key('kept'), await key('revoked')]
  await sameAccount(old, renewed)
  const agentId = await newAgentId()
  await assignCredential(call, old.credentialId, agentId)
  let first = true
  const held = new Proxy(call.db, {
    get(target, key) {
      if (key === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          if (first) {
            first = false
            await updateCredentialStatus(call.db, {
              credentialId: renewed.credentialId,
              status: 'revoked',
            })
          }
          return target.batch(statements)
        }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const before = (await findAgentById(call.db, agentId))?.currentVersion

  await expect(
    replaceCredential({ ...call, db: held }, renewed.credentialId, agentId, old.credentialId),
  ).rejects.toThrow('credential_unavailable: inactive credential')
  expect((await findAgentById(call.db, agentId))?.currentVersion).toBe(before)
  expect(await findCredentialGrant(call.db, renewed.credentialId, agentId)).toBeUndefined()
})

it('moves an agent off a replaced credential after another provider’s key was unassigned first', async () => {
  const call = credentialCall()
  const key = (provider: string, name: string) =>
    putCredential(call, env, { requestId: uuidv7(), provider, secret: `sk-${name}-1234` })
  const [old, renewed, other] = [
    await key('openai', 'old-openai'),
    await key('openai', 'renewed-openai'),
    await key('xai', 'other-xai'),
  ]
  await sameAccount(old, renewed)
  const agentId = await newAgentId()
  await assignCredential(call, old.credentialId, agentId)
  await assignCredential(call, other.credentialId, agentId)
  let first = true
  const real = call.db
  const racing = new Proxy(real, {
    get(target, key) {
      if (key === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          if (first) {
            first = false
            await assignCredential(call, other.credentialId, agentId, true)
          }
          return target.batch(statements)
        }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  expect(
    await replaceCredential(
      { ...call, db: racing },
      renewed.credentialId,
      agentId,
      old.credentialId,
    ),
  ).toEqual({ moved: true })
  const row = await findAgentById(call.db, agentId)
  const version = await versionRow(call.db, agentId, row?.currentVersion ?? 0)
  const settings: unknown = JSON.parse(version?.settingsJson ?? '{}')
  expect(settings).toMatchObject({ credentials: { primary: { openai: renewed.credentialId } } })
  expect(settings).not.toMatchObject({ credentials: { primary: { xai: other.credentialId } } })
})

it('moves no agent onto a credential of another or an unknown account', async () => {
  const call = credentialCall()
  const key = (name: string) =>
    putCredential(call, env, { requestId: uuidv7(), provider: 'openai', secret: `sk-${name}-1234` })
  const [old, other, unknown] = [await key('account-a'), await key('account-b'), await key('none')]
  await sameAccount(old)
  await sameAccount(other)
  const agentId = await newAgentId()
  await assignCredential(call, old.credentialId, agentId)
  const before = (await findAgentById(call.db, agentId))?.currentVersion
  for (const next of [other, unknown])
    await expect(
      replaceCredential(call, next.credentialId, agentId, old.credentialId),
    ).rejects.toThrow('credential_conflict: account_unverified')
  // Nor from a credential with no account recorded, such as one registered by the CLI.
  await expect(
    replaceCredential(call, old.credentialId, agentId, unknown.credentialId),
  ).rejects.toThrow('credential_conflict: account_unverified')
  // Two sign-ins whose ID tokens could not be verified did not show the same account.
  const [first, second] = [await key('unverified-a'), await key('unverified-b')]
  for (const { credentialId } of [first, second])
    await recordSubscriptionAccount(call.db, {
      credentialId,
      clientId: 'issued-client',
      accountRef: null,
    })
  await assignCredential(call, first.credentialId, agentId)
  const unverified = (await findAgentById(call.db, agentId))?.currentVersion
  await expect(
    replaceCredential(call, second.credentialId, agentId, first.credentialId),
  ).rejects.toThrow('credential_conflict: account_unverified')
  expect((await findAgentById(call.db, agentId))?.currentVersion).toBe(unverified)
  expect(before).toBeLessThan(unverified ?? 0)
})

it('refuses a replacement without the credential it replaces at the RPC boundary', async () => {
  const rpc: { replaceCredential(...args: unknown[]): Promise<unknown> } = exports.default
  await expect(
    Promise.resolve(rpc.replaceCredential(uuidv7(), await newAgentId())),
  ).rejects.toThrow('Invalid credential operation')
})

it('writes no version when unassigning a credential the agent does not select', async () => {
  const db = managementDb(env.MANAGEMENT_DB)
  const agentId = await newAgentId()
  const credential = await exports.default.putCredential({
    requestId: uuidv7(),
    provider: 'openai',
    secret: 'sk-unselected-unassign-1234',
  })
  await exports.default.grantCredential(credential.credentialId, agentId)
  const before = (await findAgentById(db, agentId))?.currentVersion

  const result = await exports.default.unassignCredential(credential.credentialId, agentId)
  expect(result.agents).toEqual([{ agentId, version: before }])
  expect((await findAgentById(db, agentId))?.currentVersion).toBe(before)
  expect(await findCredentialGrant(db, credential.credentialId, agentId)).toBeUndefined()
})

it('keeps the grant of a credential selected after an unassign read it as unselected', async () => {
  const db = managementDb(env.MANAGEMENT_DB)
  const agentId = await newAgentId()
  const call = credentialCall()
  const credential = await putCredential(call, env, {
    requestId: uuidv7(),
    provider: 'openai',
    secret: 'sk-selected-meanwhile-1234',
  })
  await exports.default.grantCredential(credential.credentialId, agentId)
  const gate = Promise.withResolvers<void>()
  const reached = Promise.withResolvers<void>()
  let stalling = true
  const stalled = new Proxy(db, {
    get(target, key) {
      if (key === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          if (stalling) {
            stalling = false
            reached.resolve()
            await gate.promise
          }
          return target.batch(statements)
        }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const unassign = assignCredential(
    { ...call, db: stalled },
    credential.credentialId,
    agentId,
    true,
  )
  await reached.promise
  await assignCredential(call, credential.credentialId, agentId)
  gate.resolve()

  await expect(unassign).rejects.toThrow('credential_conflict')
  expect(await findCredentialGrant(db, credential.credentialId, agentId)).toBeDefined()
  expect(
    (await listAllAgentCredentialRefs(db)).some(
      (ref) => ref.agentId === agentId && ref.credentialId === credential.credentialId,
    ),
  ).toBe(true)
})
