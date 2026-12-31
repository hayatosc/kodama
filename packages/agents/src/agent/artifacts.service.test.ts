import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { ARTIFACT_UPLOAD_GRACE_MS, artifactRow } from './local-db/artifacts.repository.ts'
import { openLocalDb } from './local-db/local.ts'
import { setAlarm } from './runtime/alarms.ts'
import { ARTIFACT_TRASH_MS, EXTENSION_RETENTION_MS, MAX_ARTIFACT_BYTES } from '../contracts.ts'
import { newAgentId } from '../testing/management.ts'
import { rejectionInObject } from '../testing/rpc.ts'
import {
  listAllArtifacts,
  updateArtifactExpiresAt,
  updateArtifactStorageKey,
} from '../testing/test-db.repository.ts'
import {
  cleanupArtifacts,
  deleteArtifact,
  discardArtifact,
  downloadArtifact,
  readArtifacts,
  uploadArtifact,
} from './artifacts.service.ts'

const wake = async (_at: number | undefined) => undefined
const png = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  ),
  (c) => c.charCodeAt(0),
)
const zip = new Uint8Array([80, 75, 5, 6, ...Array.from({ length: 18 }, () => 0)])
afterEach(() => vi.restoreAllMocks())

it('round trips PNG and ZIP bytes through owner RPC, eviction, pagination and deletion', async () => {
  const owner = await newAgentId()
  const other = await newAgentId()
  const first = await exports.default.uploadArtifact(owner, {
    filename: 'pixel.png',
    mediaType: 'image/png',
    bytes: png,
  })
  const second = await exports.default.uploadArtifact(owner, {
    filename: 'empty.zip',
    mediaType: 'application/zip',
    bytes: zip,
  })
  expect(first.expiresAt - first.createdAt).toBe(EXTENSION_RETENTION_MS)
  expect(Object.keys(first).sort()).toEqual([
    'artifactId',
    'createdAt',
    'expiresAt',
    'filename',
    'mediaType',
    'size',
  ])
  await evictDurableObject(env.AGENTS.getByName(owner))
  expect(await exports.default.listArtifacts(owner, { limit: 1 })).toEqual([first])
  expect(await exports.default.listArtifacts(owner, { cursor: first.artifactId })).toEqual([second])
  expect((await exports.default.downloadArtifact(owner, first.artifactId)).bytes).toEqual(png)
  expect((await exports.default.downloadArtifact(owner, second.artifactId)).bytes).toEqual(zip)
  expect(await exports.default.listArtifacts(other)).toEqual([])
  expect(
    await rejectionInObject(env.AGENTS.getByName(other), (agent) =>
      agent.downloadArtifact(first.artifactId),
    ),
  ).toContain('artifact_unavailable')
  await exports.default.deleteArtifact(other, first.artifactId)
  expect((await exports.default.downloadArtifact(owner, first.artifactId)).bytes).toEqual(png)
  await exports.default.deleteArtifact(owner, first.artifactId)
  await exports.default.deleteArtifact(owner, first.artifactId)
  expect(await exports.default.listArtifacts(owner)).toEqual([second])
  expect(await env.ARCHIVE.get(`artifacts/${owner}/${first.artifactId}`)).toBeNull()
})

it('accepts arbitrary formats and the exact byte boundary, refusing oversized uploads before R2', async () => {
  const owner = await newAgentId()
  const accepted = await exports.default.uploadArtifact(owner, {
    filename: 'opaque.custom',
    mediaType: 'application/x-unknown',
    bytes: new Uint8Array(MAX_ARTIFACT_BYTES),
  })
  expect(accepted.size).toBe(MAX_ARTIFACT_BYTES)
  expect(
    await rejectionInObject(env.AGENTS.getByName(owner), (agent) =>
      agent.uploadArtifact({
        filename: 'large.bin',
        mediaType: 'application/octet-stream',
        bytes: new Uint8Array(MAX_ARTIFACT_BYTES + 1),
      }),
    ),
  ).toContain('TypeError')
  expect(await exports.default.listArtifacts(owner)).toEqual([accepted])
})

it('collects a hidden reservation after R2 committed but the upload response was lost', async () => {
  const owner = await newAgentId()
  const stub = env.AGENTS.getByName(owner)
  let id = ''
  await runInDurableObject(stub, async (_, state) => {
    const db = await openLocalDb(state.storage)
    const put = env.ARCHIVE.put.bind(env.ARCHIVE)
    const failure = vi.spyOn(env.ARCHIVE, 'put').mockImplementation(async (...args) => {
      await put(...args)
      throw new Error('lost_upload_response')
    })
    await expect(
      uploadArtifact(
        db,
        env.ARCHIVE,
        owner,
        { filename: 'orphan.zip', mediaType: 'application/zip', bytes: zip },
        wake,
      ),
    ).rejects.toThrow('lost_upload_response')
    failure.mockRestore()
    const row = listAllArtifacts(db.sql)[0]
    if (!row) throw new Error('Missing reservation')
    id = row.id
    expect(row.state).toBe('uploading')
    expect(readArtifacts(db)).toEqual([])
    expect(await env.ARCHIVE.get(row.storageKey)).not.toBeNull()
    await expect(downloadArtifact(db, env.ARCHIVE, owner, id)).rejects.toThrow(
      'artifact_unavailable',
    )
  })
  await evictDurableObject(stub)
  await runInDurableObject(stub, async (_, state) => {
    const db = await openLocalDb(state.storage)
    await cleanupArtifacts(db, env.ARCHIVE, owner, wake, Date.now() + ARTIFACT_UPLOAD_GRACE_MS + 1)
    expect(artifactRow(db, id)).toBeUndefined()
    expect(await env.ARCHIVE.get(`artifacts/${owner}/${id}`)).toBeNull()
  })
})

it('hides a failed deletion and retries it after eviction without touching archived objects', async () => {
  const owner = await newAgentId()
  const stub = env.AGENTS.getByName(owner)
  const file = await exports.default.uploadArtifact(owner, {
    filename: 'delete.png',
    mediaType: 'image/png',
    bytes: png,
  })
  await env.ARCHIVE.put('archive/sentinel', zip)
  await runInDurableObject(stub, async (_, state) => {
    const db = await openLocalDb(state.storage)
    const failure = vi.spyOn(env.ARCHIVE, 'delete').mockRejectedValue(new Error('r2_unavailable'))
    await expect(deleteArtifact(db, env.ARCHIVE, owner, file.artifactId, wake)).rejects.toThrow(
      'r2_unavailable',
    )
    failure.mockRestore()
    expect(artifactRow(db, file.artifactId)?.state).toBe('deleting')
    expect(readArtifacts(db)).toEqual([])
  })
  await evictDurableObject(stub)
  await runInDurableObject(stub, async (_, state) => {
    const db = await openLocalDb(state.storage)
    await cleanupArtifacts(db, env.ARCHIVE, owner, wake)
    expect(artifactRow(db, file.artifactId)).toBeUndefined()
  })
  expect(await env.ARCHIVE.get(`artifacts/${owner}/${file.artifactId}`)).toBeNull()
  expect(await env.ARCHIVE.get('archive/sentinel')).not.toBeNull()
})

it('collects expired bytes through the shared purpose-based object alarm', async () => {
  const owner = await newAgentId()
  const file = await exports.default.uploadArtifact(owner, {
    filename: 'expires.png',
    mediaType: 'image/png',
    bytes: png,
  })
  const stub = env.AGENTS.getByName(owner)
  await runInDurableObject(stub, async (_, state) => {
    const db = await openLocalDb(state.storage)
    updateArtifactExpiresAt(db.sql, { id: file.artifactId, expiresAt: Date.now() - 1 })
    await setAlarm(state.storage, 'artifacts', Date.now() - 1)
  })
  await runDurableObjectAlarm(stub)
  expect(await exports.default.listArtifacts(owner)).toEqual([])
  expect(await env.ARCHIVE.get(`artifacts/${owner}/${file.artifactId}`)).toBeNull()
})

it('hides expired artifacts before cleanup and refuses even a local row with a foreign key', async () => {
  const owner = await newAgentId()
  const file = await exports.default.uploadArtifact(owner, {
    filename: 'expires.zip',
    mediaType: 'application/zip',
    bytes: zip,
  })
  await runInDurableObject(env.AGENTS.getByName(owner), async (_, state) => {
    const db = await openLocalDb(state.storage)
    updateArtifactStorageKey(db.sql, {
      id: file.artifactId,
      storageKey: `artifacts/another/${file.artifactId}`,
      expiresAt: file.expiresAt,
    })
    await expect(downloadArtifact(db, env.ARCHIVE, owner, file.artifactId)).rejects.toThrow(
      'artifact_unavailable',
    )
    await expect(deleteArtifact(db, env.ARCHIVE, owner, file.artifactId, wake)).rejects.toThrow(
      'artifact_unavailable',
    )
    updateArtifactStorageKey(db.sql, {
      id: file.artifactId,
      storageKey: `artifacts/${owner}/${file.artifactId}`,
      expiresAt: Date.now() - 1,
    })
    expect(readArtifacts(db)).toEqual([])
    await expect(downloadArtifact(db, env.ARCHIVE, owner, file.artifactId)).rejects.toThrow(
      'artifact_unavailable',
    )
    await cleanupArtifacts(db, env.ARCHIVE, owner, wake)
    expect(artifactRow(db, file.artifactId)).toBeUndefined()
  })
  expect(await env.ARCHIVE.get(`artifacts/${owner}/${file.artifactId}`)).toBeNull()
})

it('keeps a discarded file for a week, in which only a restore brings it back', async () => {
  const owner = await newAgentId()
  const other = await newAgentId()
  const file = await exports.default.uploadArtifact(owner, {
    filename: 'pixel.png',
    mediaType: 'image/png',
    bytes: png,
  })
  const discard = () =>
    runInDurableObject(env.AGENTS.getByName(owner), async (_instance, state) => {
      const db = await openLocalDb(state.storage)
      return discardArtifact(db, owner, file.artifactId, (at) =>
        setAlarm(state.storage, 'artifacts', at),
      )
    })
  const availability = async (agentId: string) =>
    (await exports.default.artifactsAvailability(agentId, [file.artifactId]))[file.artifactId]

  expect(await discard()).toEqual({ filename: 'pixel.png' })
  expect(await discard()).toBeUndefined()
  expect(await exports.default.listArtifacts(owner)).toEqual([])
  await expect(
    Promise.resolve(exports.default.downloadArtifact(owner, file.artifactId)),
  ).rejects.toThrow('artifact_unavailable')
  expect(await availability(owner)).toBe('deleted')
  expect(await availability(other)).toBe('gone')
  await expect(
    Promise.resolve(exports.default.restoreArtifact(other, file.artifactId)),
  ).rejects.toThrow('artifact_unavailable')

  await exports.default.restoreArtifact(owner, file.artifactId)
  await exports.default.restoreArtifact(owner, file.artifactId)
  expect(await exports.default.listArtifacts(owner)).toEqual([file])
  expect((await exports.default.downloadArtifact(owner, file.artifactId)).bytes).toEqual(png)

  const dropped = await exports.default.uploadArtifact(owner, {
    filename: 'empty.zip',
    mediaType: 'application/zip',
    bytes: zip,
  })
  const stored = async () => (await env.ARCHIVE.list({ prefix: `artifacts/${owner}/` })).objects
  const before = (await stored()).length
  await runInDurableObject(env.AGENTS.getByName(owner), async (_instance, state) =>
    discardArtifact(await openLocalDb(state.storage), owner, dropped.artifactId, wake),
  )
  expect(await stored()).toHaveLength(before)
  await exports.default.deleteArtifact(owner, dropped.artifactId)
  expect(await stored()).toHaveLength(before - 1)

  await discard()
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + ARTIFACT_TRASH_MS + 1)
  expect(await availability(owner)).toBe('gone')
  await expect(
    Promise.resolve(exports.default.restoreArtifact(owner, file.artifactId)),
  ).rejects.toThrow('artifact_unavailable')
  now.mockRestore()
})
