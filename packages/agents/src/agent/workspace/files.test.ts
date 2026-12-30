import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { insertWork, updateWorkStatus } from '../../control-plane/work.repository.ts'
import { management, newAgentId, seedOnce, updateSettings } from '../../testing/management.ts'
import { findAgentById } from '../../control-plane/registry.repository.ts'
import {
  isMemoryAgentRequest,
  requestBody,
  textResponse,
  toolCallResponse,
  toolOutputs,
} from '../../testing/model.ts'
import { getWork } from '../../control-plane/work.repository.ts'
import { updateAgentVersions } from '../../testing/test-db.repository.ts'
import { openLocalDb } from '../local-db/local.ts'
import { sampleSlides } from '../../testing/office.ts'

beforeAll(seedOnce)

async function waitApplied(agentId: string): Promise<void> {
  await expect
    .poll(async () => (await findAgentById(management, agentId))?.appliedVersion, {
      timeout: 15_000,
    })
    .toBe((await findAgentById(management, agentId))?.currentVersion)
}

describe('workspace shared files', () => {
  it('previews shared slides only from its own room', async () => {
    const member = await newAgentId()
    const createRoom = (name: string) =>
      exports.default.createWorkspace({
        requestId: uuidv7(),
        name,
        instructions: '',
        memberIds: [member],
      })
    const room = await createRoom('発表の部屋')
    const other = await createRoom('ほかの部屋')
    const file = await exports.default.uploadWorkspaceFile(room.workspaceId, {
      requestId: 'slides-1',
      filename: 'plan.pptx',
      mediaType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      bytes: sampleSlides(),
    })
    expect(await exports.default.previewWorkspaceFile(room.workspaceId, file.fileId)).toMatchObject(
      { kind: 'slides' },
    )
    await expect(
      Promise.resolve(exports.default.previewWorkspaceFile(other.workspaceId, file.fileId)),
    ).rejects.toThrow('workspace_file_unavailable')
  })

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
    const dmDownload = await exports.default.downloadArtifact(research, artifact.artifactId)
    expect(dmDownload.bytes).toEqual(bytes)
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
    const concurrentArtifact = await exports.default.uploadArtifact(research, {
      filename: 'dm-concurrent.txt',
      mediaType: 'text/plain',
      bytes,
    })
    const concurrentRequest = {
      requestId: 'import-concurrent',
      agentId: research,
      artifactId: concurrentArtifact.artifactId,
    }
    const [firstImport, secondImport] = await Promise.all([
      exports.default.importWorkspaceDmArtifact(room.workspaceId, concurrentRequest),
      exports.default.importWorkspaceDmArtifact(room.workspaceId, concurrentRequest),
    ])
    expect(firstImport.fileId).toBe(secondImport.fileId)
    expect(
      (await exports.default.listWorkspaceFiles(room.workspaceId)).filter(
        (file) => file.fileId === firstImport.fileId,
      ),
    ).toHaveLength(1)
    await expect(
      Promise.resolve(
        exports.default.importWorkspaceDmArtifact(room.workspaceId, {
          ...concurrentRequest,
          artifactId: artifact.artifactId,
        }),
      ),
    ).rejects.toThrow('workspace_file_conflict')
    const uploadRequest = {
      requestId: 'upload-concurrent',
      filename: 'concurrent.txt',
      mediaType: 'text/plain',
      bytes,
    }
    const [firstUpload, secondUpload] = await Promise.all([
      exports.default.uploadWorkspaceFile(room.workspaceId, uploadRequest),
      exports.default.uploadWorkspaceFile(room.workspaceId, uploadRequest),
    ])
    expect(firstUpload.fileId).toBe(secondUpload.fileId)
    expect(
      (await exports.default.listWorkspaceFiles(room.workspaceId)).filter(
        (file) => file.fileId === firstUpload.fileId,
      ),
    ).toHaveLength(1)
    await exports.default.deleteWorkspaceFile(room.workspaceId, {
      requestId: 'delete-1',
      fileId: first.fileId,
    })
    expect(
      (await exports.default.listWorkspaceFiles(room.workspaceId))
        .map((file) => file.fileId)
        .toSorted(),
    ).toEqual([imported.fileId, firstImport.fileId, firstUpload.fileId].toSorted())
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
    const again = await stub.workspaceSaveWorkArtifact({
      workId: runningWorkId,
      sourceMessageId,
      authorAgentId: research,
      memberGeneration: generation,
      artifactId: uuidv7(),
      filename: 'running.txt',
      mediaType: 'text/plain',
      bytes: new TextEncoder().encode('corrected'),
    })
    expect(
      (await exports.default.listWorkspaceFiles(room.workspaceId)).map((file) => file.fileId),
    ).toEqual([again.fileId])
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
    ).toEqual([again.fileId])
    await runInDurableObject(stub, async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      expect(
        local.sql
          .exec<{ file_id: string; state: string }>(
            'SELECT file_id, state FROM workspace_files ORDER BY file_id',
          )
          .toArray(),
      ).toEqual([
        { file_id: saved.fileId, state: 'deleted' },
        { file_id: again.fileId, state: 'ready' },
      ])
    })
  }, 60_000)

  it('releases failed uploads for retry while explicit deletes stay tombstones', async () => {
    const research = await newAgentId()
    const room = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '失敗予約室',
      instructions: '',
      memberIds: [research],
    })
    const bytes = new TextEncoder().encode('再試行本文')
    const upload = {
      requestId: 'retry-upload',
      filename: 'retry.txt',
      mediaType: 'text/plain',
      bytes,
    }
    const putSpy = vi.spyOn(env.ARCHIVE, 'put').mockRejectedValueOnce(new Error('put failed'))
    const deleteSpy = vi
      .spyOn(env.ARCHIVE, 'delete')
      .mockRejectedValueOnce(new Error('delete failed'))
    try {
      await expect(
        Promise.resolve(exports.default.uploadWorkspaceFile(room.workspaceId, upload)),
      ).rejects.toThrow('put failed')
      putSpy.mockRestore()
      deleteSpy.mockRestore()
      const stub = env.AGENTS.getByName(workspaceObjectName(room.workspaceId))
      await runInDurableObject(stub, async (instance, state) => {
        await state.storage.setAlarm(Date.now())
        await instance.alarm()
      })
      const retried = await exports.default.uploadWorkspaceFile(room.workspaceId, upload)
      expect(retried).toMatchObject({ filename: 'retry.txt', state: 'ready' })
      expect(
        await exports.default.downloadWorkspaceFile(room.workspaceId, retried.fileId),
      ).toMatchObject({ bytes })
      await runInDurableObject(stub, async (instance, state) => {
        await state.storage.setAlarm(Date.now())
        await instance.alarm()
      })
      expect(
        await exports.default.downloadWorkspaceFile(room.workspaceId, retried.fileId),
      ).toMatchObject({ bytes })
    } finally {
      putSpy.mockRestore()
      deleteSpy.mockRestore()
    }
    const explicit = await exports.default.uploadWorkspaceFile(room.workspaceId, {
      requestId: 'explicit-delete',
      filename: 'explicit.txt',
      mediaType: 'text/plain',
      bytes,
    })
    await exports.default.deleteWorkspaceFile(room.workspaceId, {
      requestId: 'explicit-delete-op',
      fileId: explicit.fileId,
    })
    await expect(
      Promise.resolve(
        exports.default.uploadWorkspaceFile(room.workspaceId, {
          requestId: 'explicit-delete',
          filename: 'explicit.txt',
          mediaType: 'text/plain',
          bytes,
        }),
      ),
    ).rejects.toThrow()
  }, 60_000)

  it('waits for the settings of a member that was just changed before it starts a work', async () => {
    const member = await newAgentId()
    await updateSettings(member, { tools: ['current_time'] })
    await waitApplied(member)
    const room = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '変更直後の部屋',
      instructions: '',
      memberIds: [member],
    })
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('Done'))
    try {
      const sent = await exports.default.sendWorkspaceMessage(room.workspaceId, {
        requestId: uuidv7(),
        content: 'Write a note',
      })
      const version = (await findAgentById(management, member))?.currentVersion ?? 1
      const applied = (appliedVersion: number) =>
        updateAgentVersions(management, {
          agentId: member,
          currentVersion: version,
          appliedVersion,
        })
      await applied(version - 1)
      const starting = exports.default.startWork({
        requestId: 'work-just-changed',
        workspaceId: room.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: member,
        title: 'Note',
        context: '',
      })
      await new Promise((resolve) => setTimeout(resolve, 700))
      await applied(version)
      const work = await starting
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('completed')
    } finally {
      spy.mockRestore()
    }
  }, 60_000)

  it('calculates over the files of a work and saves what the code makes only when files are allowed', async () => {
    const member = await newAgentId()
    await updateSettings(member, { toolPolicy: {} })
    await waitApplied(member)
    const room = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '集計の部屋',
      instructions: '',
      memberIds: [member],
    })
    const table = await exports.default.uploadWorkspaceFile(room.workspaceId, {
      requestId: 'work-table',
      filename: 'costs.csv',
      mediaType: 'text/csv',
      bytes: new TextEncoder().encode('item,cost\nA,7\nB,35'),
    })
    const code = `export default (_, [file]) => {
      const total = file.text.split('\\n').slice(1).reduce((sum, row) => sum + Number(row.split(',')[1]), 0)
      return { result: { total }, files: [{ filename: 'total.txt', mediaType: 'text/plain', bytes: new TextEncoder().encode(String(total)) }] }
    }`
    const outputs: string[] = []
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body) || !body.includes('Work: ')) return textResponse('Noted')
      const seen = toolOutputs(body)
      if (seen.length === 0)
        return toolCallResponse({
          name: 'execute_code',
          arguments: { code, files: [table.fileId] },
        })
      outputs.push(seen.join('\n'))
      return textResponse('Done')
    })
    try {
      const sent = await exports.default.sendWorkspaceMessage(room.workspaceId, {
        requestId: uuidv7(),
        content: 'Add up the costs',
      })
      const run = async (requestId: string, allowedTools: string[]) => {
        const work = await exports.default.startWork({
          requestId,
          workspaceId: room.workspaceId,
          sourceMessageId: sent.message.messageId,
          assigneeAgentId: member,
          title: requestId,
          context: '',
          inputIds: [table.fileId],
          allowedTools,
        })
        await expect
          .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
          .toBe('completed')
        return (await exports.default.listWorkspaceFiles(room.workspaceId)).filter(
          (file) => file.sourceWorkId === work.workId,
        )
      }
      expect(
        await run('work-total', ['execute_code', 'read_artifact', 'create_artifact']),
      ).toMatchObject([{ filename: 'total.txt', sourceKind: 'work' }])
      expect(outputs[0]).toContain('42')
      expect(await run('work-no-files', ['execute_code', 'read_artifact'])).toEqual([])
      expect(outputs[1]).toContain('create_artifact is off')
      expect(await run('work-no-read', ['execute_code', 'create_artifact'])).toEqual([])
      expect(outputs[2]).toContain('read_artifact is off')
      await updateSettings(member, { toolPolicy: { create_artifact: 'ask' } })
      await waitApplied(member)
      expect(await run('work-asks', ['execute_code', 'read_artifact', 'create_artifact'])).toEqual(
        [],
      )
      expect(outputs[3]).toContain('needs approval')
    } finally {
      spy.mockRestore()
    }
  }, 60_000)

  it('creates a workspace file through real work approval and reuses it for another member only when selected', async () => {
    const research = await newAgentId()
    const reviewer = await newAgentId()
    await updateAgentVersions(management, {
      agentId: research,
      currentVersion: 1,
      appliedVersion: 1,
    })
    await updateAgentVersions(management, {
      agentId: reviewer,
      currentVersion: 1,
      appliedVersion: 1,
    })
    await updateSettings(research, {
      tools: ['current_time', 'create_artifact', 'read_artifact'],
      toolPolicy: { create_artifact: 'ask' },
    })
    await waitApplied(research)
    const room = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '本物のファイル室',
      instructions: '',
      memberIds: [research, reviewer],
    })
    const sent = await exports.default.sendWorkspaceMessage(room.workspaceId, {
      requestId: uuidv7(),
      content: '本物の成果物を作成',
    })
    const bodies: string[] = []
    let workCalls = 0
    let fileId = ''
    let reuseCalls = 0
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      bodies.push(body)
      if (body.includes('Work: 本物の成果物作業')) {
        workCalls += 1
        if (workCalls <= 2) {
          return toolCallResponse({
            name: 'create_artifact',
            arguments: { filename: 'report.txt', content: '固有本文' },
          })
        }
        return textResponse('成果物を作成して報告します')
      }
      if (body.includes('Work: 再利用確認')) {
        reuseCalls += 1
        if (reuseCalls === 1)
          return toolCallResponse({ name: 'read_artifact', arguments: { artifactId: fileId } })
        return textResponse('内容を確認しました')
      }
      if (body.includes('Work: 未選択確認')) {
        if (!body.includes('artifact_unavailable') && !body.includes('固有本文')) {
          return toolCallResponse({ name: 'read_artifact', arguments: { artifactId: fileId } })
        }
        return textResponse('読めませんでした')
      }
      return textResponse('了解しました')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'real-file-work',
        workspaceId: room.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '本物の成果物作業',
        context: '本物の成果物を作成',
        allowedTools: ['create_artifact'],
      })
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('waiting_approval')
      const pending = await exports.default.workDeferredCalls(room.workspaceId, work.workId)
      const approval = pending[0]
      if (approval === undefined) throw new Error('Missing approval')
      await exports.default.resolveWorkApproval(room.workspaceId, work.workId, {
        requestId: 'approve-real-file',
        approvalId: approval.approvalId,
        decision: 'approve',
      })
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('completed')
      const timeline = await exports.default.workspaceTimeline(room.workspaceId, { limit: 50 })
      const posted = timeline.messages.find((message) =>
        message.content.includes('成果物を作成して報告します'),
      )
      expect(posted).toMatchObject({
        actor: expect.objectContaining({ kind: 'agent' }),
        replyToMessageId: sent.message.messageId,
        workId: work.workId,
      })
      const files = await exports.default.listWorkspaceFiles(room.workspaceId)
      const file = files.find((item) => item.filename === 'report.txt')
      if (file === undefined) throw new Error('Missing workspace file')
      fileId = file.fileId
      expect(file).toMatchObject({
        sourceWorkId: work.workId,
        sourceMessageId: sent.message.messageId,
        sourceKind: 'work',
      })
      await exports.default.resolveWorkApproval(room.workspaceId, work.workId, {
        requestId: 'approve-real-file',
        approvalId: approval.approvalId,
        decision: 'approve',
      })
      expect(
        (await exports.default.listWorkspaceFiles(room.workspaceId)).filter(
          (item) => item.filename === 'report.txt',
        ),
      ).toHaveLength(1)
      await exports.default.changeWorkspaceMembers(room.workspaceId, {
        requestId: uuidv7(),
        memberIds: [reviewer],
      })
      const reuse = await exports.default.startWork({
        requestId: 'reuse-file-work',
        workspaceId: room.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: reviewer,
        title: '再利用確認',
        context: '再利用確認',
        inputIds: [file.fileId, file.fileId],
        allowedTools: ['read_artifact'],
      })
      expect(reuse.inputIds).toEqual([file.fileId])
      await expect
        .poll(async () => (await getWork(management, reuse.workId))?.status, { timeout: 20_000 })
        .toBe('completed')
      const reuseBodies = bodies.filter((body) => body.includes('Work: 再利用確認'))
      expect(reuseBodies).toHaveLength(2)
      expect(reuseBodies[0]).toContain(file.filename)
      expect(reuseBodies[0]).toContain(file.fileId)
      expect(reuseBodies[0]).not.toContain('固有本文')
      expect(reuseBodies[1]).toContain('固有本文')
      const unselected = await exports.default.startWork({
        requestId: 'unselected-file-work',
        workspaceId: room.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: reviewer,
        title: '未選択確認',
        context: '未選択確認',
        inputIds: [],
        allowedTools: ['read_artifact'],
      })
      await expect
        .poll(async () => (await getWork(management, unselected.workId))?.status, {
          timeout: 20_000,
        })
        .toBe('completed')
      const unselectedBodies = bodies.filter((body) => body.includes('Work: 未選択確認'))
      expect(unselectedBodies).toHaveLength(2)
      expect(unselectedBodies[1]).toContain('artifact_unavailable')
      expect(unselectedBodies.every((body) => !body.includes('固有本文'))).toBe(true)
      await exports.default.deleteWorkspaceFile(room.workspaceId, {
        requestId: 'delete-reused-file',
        fileId: file.fileId,
      })
      const replayed = await exports.default.startWork({
        requestId: 'reuse-file-work',
        workspaceId: room.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: reviewer,
        title: '再利用確認',
        context: '再利用確認',
        inputIds: [file.fileId],
        allowedTools: ['read_artifact'],
      })
      expect(replayed.workId).toBe(reuse.workId)
      expect(replayed.status).toBe('completed')
      await expect(
        Promise.resolve(
          exports.default.startWork({
            requestId: 'reuse-new-after-delete',
            workspaceId: room.workspaceId,
            sourceMessageId: sent.message.messageId,
            assigneeAgentId: reviewer,
            title: '再利用確認',
            context: '再利用確認',
            inputIds: [file.fileId],
            allowedTools: ['read_artifact'],
          }),
        ),
      ).rejects.toThrow('work_inputs_unavailable')
    } finally {
      fetchSpy.mockRestore()
    }
  }, 60_000)
})
