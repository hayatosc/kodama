import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { insertWork, updateWorkStatus } from '../../control-plane/work.repository.ts'
import { management, newAgentId, seedOnce } from '../../testing/management.ts'
import { updateAgentVersions } from '../../testing/test-db.repository.ts'
import { openLocalDb } from '../local-db/local.ts'

beforeAll(seedOnce)

describe('workspace shared files', () => {
  it('uploads idempotently, downloads, rejects other rooms, imports DM artifacts and deletes', async () => {
    const research = await newAgentId()
    const room = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'ファイル室',
      instructions: '',
      memberIds: [research],
    })
    const other = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '別室',
      instructions: '',
      memberIds: [research],
    })
    const bytes = new TextEncoder().encode('共有ファイル本文')
    const upload = { requestId: 'upload-1', filename: 'note.txt', mediaType: 'text/plain', bytes }
    const first = await exports.default.uploadWorkspaceFile(room.workspaceId, upload)
    const replay = await exports.default.uploadWorkspaceFile(room.workspaceId, upload)
    expect(replay.fileId).toBe(first.fileId)
    expect(first).toMatchObject({
      filename: 'note.txt',
      mediaType: 'text/plain',
      size: bytes.byteLength,
      state: 'ready',
    })
    expect(
      (await exports.default.listWorkspaceFiles(room.workspaceId)).map((file) => file.fileId),
    ).toEqual([first.fileId])
    expect(
      await exports.default.downloadWorkspaceFile(room.workspaceId, first.fileId),
    ).toMatchObject({ file: { fileId: first.fileId }, bytes })
    await expect(
      Promise.resolve(exports.default.downloadWorkspaceFile(other.workspaceId, first.fileId)),
    ).rejects.toThrow()
    const artifact = await exports.default.uploadArtifact(research, {
      filename: 'dm.txt',
      mediaType: 'text/plain',
      bytes,
    })
    const imported = await exports.default.importWorkspaceDmArtifact(room.workspaceId, {
      requestId: 'import-1',
      agentId: research,
      artifactId: artifact.artifactId,
    })
    expect(imported).toMatchObject({
      filename: 'dm.txt',
      sourceKind: 'dm_import',
      size: bytes.byteLength,
    })
    await exports.default.deleteWorkspaceFile(room.workspaceId, {
      requestId: 'delete-1',
      fileId: first.fileId,
    })
    expect(
      (await exports.default.listWorkspaceFiles(room.workspaceId)).map((file) => file.fileId),
    ).toEqual([imported.fileId])
  }, 60_000)

  it('rejects saving a work artifact after the work stopped and cleans expired tombstones', async () => {
    const research = await newAgentId()
    await updateAgentVersions(management, {
      agentId: research,
      currentVersion: 1,
      appliedVersion: 1,
    })
    const room = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '停止済み作業室',
      instructions: '',
      memberIds: [research],
    })
    const stub = env.AGENTS.getByName(workspaceObjectName(room.workspaceId))
    const generation = (await stub.workspaceState()).memberGenerations[research] ?? 1
    const now = Date.now()
    const workId = uuidv7()
    const sourceMessageId = uuidv7()
    await insertWork(management, {
      workId,
      workspaceId: room.workspaceId,
      sourceAgentId: research,
      sourceMessageId,
      sourceRequestId: uuidv7(),
      assigneeAgentId: research,
      title: '停止作業',
      context: '停止',
      sourceContent: '停止',
      workspaceRevision: 1,
      memberGeneration: generation,
      inputIds: [],
      status: 'queued',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    await updateWorkStatus(management, workId, 1, 'cancelled', now)
    const runningWorkId = uuidv7()
    await insertWork(management, {
      workId: runningWorkId,
      workspaceId: room.workspaceId,
      sourceAgentId: research,
      sourceMessageId,
      sourceRequestId: uuidv7(),
      assigneeAgentId: research,
      title: '実行中作業',
      context: '実行中',
      sourceContent: '実行中',
      workspaceRevision: 1,
      memberGeneration: generation,
      inputIds: [],
      status: 'queued',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    await updateWorkStatus(management, runningWorkId, 1, 'running', now)
    const saved = await stub.workspaceSaveWorkArtifact({
      workId: runningWorkId,
      sourceMessageId,
      authorAgentId: research,
      memberGeneration: generation,
      artifactId: uuidv7(),
      filename: 'running.txt',
      mediaType: 'text/plain',
      bytes: new TextEncoder().encode('ok'),
    })
    expect(saved).toMatchObject({ filename: 'running.txt', sourceKind: 'work' })
    await expect(
      Promise.resolve(
        stub.workspaceSaveWorkArtifact({
          workId,
          sourceMessageId,
          authorAgentId: research,
          memberGeneration: generation,
          artifactId: uuidv7(),
          filename: 'stopped.txt',
          mediaType: 'text/plain',
          bytes: new TextEncoder().encode('no'),
        }),
      ),
    ).rejects.toThrow()
    const uploaded = await exports.default.uploadWorkspaceFile(room.workspaceId, {
      requestId: 'expire-upload',
      filename: 'expired.txt',
      mediaType: 'text/plain',
      bytes: new TextEncoder().encode('expired'),
    })
    await exports.default.deleteWorkspaceFile(room.workspaceId, {
      requestId: 'expire-delete',
      fileId: uploaded.fileId,
    })
    await runInDurableObject(stub, async (instance, state) => {
      const local = await openLocalDb(state.storage)
      local.sql.exec(
        'UPDATE workspace_files SET expires_at = ? WHERE file_id = ?',
        Date.now() - 1000,
        uploaded.fileId,
      )
      await state.storage.setAlarm(Date.now())
      await instance.alarm()
    })
    expect(
      (await exports.default.listWorkspaceFiles(room.workspaceId)).map((file) => file.fileId),
    ).toEqual([saved.fileId])
    await runInDurableObject(stub, async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      expect(
        local.sql.exec<{ file_id: string }>('SELECT file_id FROM workspace_files').toArray(),
      ).toEqual([{ file_id: saved.fileId }])
    })
  }, 60_000)
})
