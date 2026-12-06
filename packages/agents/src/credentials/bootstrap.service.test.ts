/** Development bootstrap registers encrypted provider keys and seeds the installation. @module */
import { env, exports } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import { sha256Hex } from '../lib/hash.ts'
import { management, newAgentId } from '../testing/management.ts'
import {
  listAllAuditLog,
  listAllConfigVersions,
  listAllCredentials,
} from '../testing/test-db.repository.ts'
import { seedLocalCredentials } from './bootstrap.service.ts'
import { credentialFingerprint } from './encryption.ts'

it('bootstraps idempotently without returning the key', async () => {
  const request = () =>
    new Request('http://localhost', {
      method: 'POST',
      body: JSON.stringify({ openai: 'local-provider-test-key' }),
    })
  const result = await seedLocalCredentials(env, request(), () => exports.default.seed())
  expect(result.seeded.memoryAgentId).toBeTruthy()
  expect(result.credentials.openai).toBeTruthy()
  expect(JSON.stringify(result)).not.toContain('local-provider-test-key')
  const audit = JSON.stringify(await listAllAuditLog(management))
  expect(audit).not.toContain(await sha256Hex('local-provider-test-key'))
  expect(audit).toContain(
    await credentialFingerprint('local-provider-test-key', env.CREDENTIAL_KEK_V1),
  )
  const versions = await listAllConfigVersions(management)
  expect(await seedLocalCredentials(env, request(), () => exports.default.seed())).toEqual(result)
  expect(await listAllConfigVersions(management)).toEqual(versions)
})

it('replaces the provider key without writing configuration versions', async () => {
  const bootstrap = (key: string) =>
    seedLocalCredentials(
      env,
      new Request('http://localhost', {
        method: 'POST',
        body: JSON.stringify({ openai: key }),
      }),
      () => exports.default.seed(),
    )
  const initial = await bootstrap('initial-local-provider-key')
  await newAgentId()
  const versions = await listAllConfigVersions(management)
  const replaced = await bootstrap('different-local-provider-key')
  expect(await listAllConfigVersions(management)).toEqual(versions)
  const openai = (await listAllCredentials(management)).filter(
    (row) => row.provider === 'openai' && row.status !== 'revoked',
  )
  expect(openai.map((row) => row.credentialId)).toEqual([replaced.credentials.openai])
  expect(replaced.credentials.openai).not.toBe(initial.credentials.openai)
})

it('makes a key the provider used before its credential again', async () => {
  const bootstrap = async (key: string) =>
    (
      await seedLocalCredentials(
        env,
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({ openai: key }),
        }),
        () => exports.default.seed(),
      )
    ).credentials.openai
  await bootstrap('returning-local-provider-key')
  await bootstrap('intervening-local-provider-key')
  const returned = await bootstrap('returning-local-provider-key')
  const openai = (await listAllCredentials(management)).filter(
    (row) => row.provider === 'openai' && row.status !== 'revoked',
  )
  expect(openai.map((row) => row.credentialId)).toEqual([returned])
  expect(openai[0]?.fingerprint).toBe(
    await credentialFingerprint('returning-local-provider-key', env.CREDENTIAL_KEK_V1),
  )
})

it('does not echo malformed secret input', async () => {
  await expect(
    seedLocalCredentials(
      env,
      new Request('http://localhost', { method: 'POST', body: 'sk-malformed123456' }),
      () => exports.default.seed(),
    ),
  ).rejects.toThrow('Invalid credential JSON')
})
