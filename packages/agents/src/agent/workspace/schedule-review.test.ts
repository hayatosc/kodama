import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, expect, it, vi } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { management, newAgentId, seedOnce, updateSettings } from '../../testing/management.ts'
import { findAgentById } from '../../control-plane/registry.repository.ts'
import {
  isMemoryAgentRequest,
  requestBody,
  textResponse,
  toolCallResponse,
} from '../../testing/model.ts'
import { updateAgentVersions } from '../../testing/test-db.repository.ts'
import { isWorkspaceStreamEvent } from '../../events.ts'
beforeAll(seedOnce)
it('accepts an inbound schedule frame', () => {
  expect(
    isWorkspaceStreamEvent({ type: 'schedule', workspaceId: uuidv7(), scheduleId: uuidv7() }),
  ).toBe(true)
})
it('replays, siblings, a waiting approval and a 21st schedule', async () => {
  const agentId = await newAgentId(),
    other = await newAgentId()
  for (const id of [agentId, other])
    await updateAgentVersions(management, { agentId: id, currentVersion: 1, appliedVersion: 1 })
  await updateSettings(agentId, {
    tools: ['current_time', 'create_artifact'],
    toolPolicy: { create_artifact: 'ask' },
  })
  await expect
    .poll(async () => (await findAgentById(management, agentId))?.appliedVersion, {
      timeout: 20000,
    })
    .toBe((await findAgentById(management, agentId))?.currentVersion)
  const { workspaceId } = await exports.default.createWorkspace({
    requestId: uuidv7(),
    name: '予約枠の比較',
    instructions: '',
    memberIds: [agentId, other],
  })
  const stub = env.AGENTS.getByName(workspaceObjectName(workspaceId))
  const wake = () => runInDurableObject(stub, async (o) => o.alarm())
  const list = () => exports.default.listWorkSchedules(workspaceId)
  let calls = 0
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const body = requestBody(init)
    if (isMemoryAgentRequest(body)) return textResponse('')
    if (body.includes('Work: 原稿の更新')) {
      calls++
      return toolCallResponse({
        name: 'create_artifact',
        arguments: { filename: 'report.txt', content: '判定条件' },
      })
    }
    return textResponse('条件を確認しました。')
  })
  try {
    const sent = await exports.default.sendWorkspaceMessage(workspaceId, {
      requestId: uuidv7(),
      content: '判定条件を一つにまとめる',
      mentions: [agentId],
    })
    const create = {
      requestId: uuidv7(),
      workspaceId,
      assigneeAgentId: agentId,
      sourceMessageId: sent.message.messageId,
      title: '原稿の更新',
      everySeconds: 60,
      maxExecutions: 3,
      allowedTools: ['create_artifact'],
    }
    const { scheduleId } = await exports.default.createWorkSchedule(create)
    const due = async () =>
      runInDurableObject(stub, async (_o, state) => {
        state.storage.sql.exec(
          'UPDATE workspace_work_schedules SET next_due = ? WHERE schedule_id=?',
          Date.now() - 5000,
          scheduleId,
        )
      })
    await due()
    await runInDurableObject(stub, async (o) => Promise.all([o.alarm(), o.alarm()]).then(() => {}))
    await expect
      .poll(async () => (await list())[0]?.latestWorkStatus, { timeout: 30000 })
      .toBe('waiting_approval')
    const first = (await list())[0]?.latestWorkId
    if (!first) throw Error('Missing scheduled Work')
    const before = calls
    await due()
    await wake()
    const { alarmAt, startedAt } = await runInDurableObject(stub, async (instance, state) => {
      state.storage.sql.exec(
        'UPDATE kodama_workspace_extraction SET enqueued_through = pending_through',
      )
      await state.storage.deleteAlarm()
      const startedAt = Date.now()
      await instance.alarm()
      return { alarmAt: await state.storage.getAlarm(), startedAt }
    })
    expect(alarmAt).toBeGreaterThanOrEqual(startedAt + 60_000)
    expect
      .soft((await list())[0])
      .toMatchObject({ executions: 1, latestWorkId: first, latestWorkStatus: 'waiting_approval' })
    expect(calls).toBe(before)
    expect.soft(await exports.default.workDeferredCalls(workspaceId, first)).toHaveLength(1)
    const ready = await exports.default.createWorkSchedule({
      ...create,
      requestId: uuidv7(),
      title: '確認のみ',
      allowedTools: [],
    })
    await runInDurableObject(stub, async (_o, state) => {
      for (let i = 1; i < 20; i++)
        state.storage.sql.exec(
          `INSERT INTO workspace_work_schedules (schedule_id,workspace_id,request_id,payload_hash,source_message_id,assignee_agent_id,member_generation,title,context,input_ids_json,every_seconds,start_at,max_executions,executions,state,next_due,latest_work_id,created_at,updated_at) SELECT ?,workspace_id,?,payload_hash,source_message_id,assignee_agent_id,member_generation,title,context,input_ids_json,every_seconds,start_at,max_executions,executions,state,next_due,latest_work_id,created_at,updated_at FROM workspace_work_schedules WHERE schedule_id=?`,
          uuidv7(),
          uuidv7(),
          scheduleId,
        )
      state.storage.sql.exec(
        'UPDATE workspace_work_schedules SET next_due=? WHERE schedule_id=?',
        Date.now() - 5,
        ready.scheduleId,
      )
    })
    await wake()
    await wake()
    const due21 = (await list()).find((row) => row.scheduleId === ready.scheduleId)
    await exports.default.changeWorkspaceMembers(workspaceId, {
      requestId: uuidv7(),
      memberIds: [other],
    })
    await exports.default.changeWorkspaceMembers(workspaceId, {
      requestId: uuidv7(),
      memberIds: [other, agentId],
    })
    expect((await list()).every((row) => row.state === 'suspended')).toBe(true)
    await expect(
      Promise.resolve(
        exports.default.controlWorkSchedule(workspaceId, scheduleId, {
          requestId: uuidv7(),
          action: 'resume',
        }),
      ),
    ).rejects.toThrow('work_assignee_unavailable')
    expect(due21?.executions).toBe(1)
  } finally {
    spy.mockRestore()
  }
}, 100000)

it('rejects a schedule occurrence after leave and rejoin changes the member generation', async () => {
  const agentId = await newAgentId()
  const other = await newAgentId()
  for (const id of [agentId, other])
    await updateAgentVersions(management, { agentId: id, currentVersion: 1, appliedVersion: 1 })
  await updateSettings(agentId, { tools: ['current_time'] })
  await expect
    .poll(async () => (await findAgentById(management, agentId))?.appliedVersion, {
      timeout: 20000,
    })
    .toBe((await findAgentById(management, agentId))?.currentVersion)
  const { workspaceId } = await exports.default.createWorkspace({
    requestId: uuidv7(),
    name: '世代交代の予約',
    instructions: '',
    memberIds: [agentId, other],
  })
  const stub = env.AGENTS.getByName(workspaceObjectName(workspaceId))
  const sent = await exports.default.sendWorkspaceMessage(workspaceId, {
    requestId: uuidv7(),
    content: '世代交代を確認する',
    mentions: [agentId],
  })
  const { scheduleId } = await exports.default.createWorkSchedule({
    requestId: uuidv7(),
    workspaceId,
    assigneeAgentId: agentId,
    sourceMessageId: sent.message.messageId,
    title: '世代交代の作業',
    everySeconds: 60,
    maxExecutions: 1,
    allowedTools: [],
  })
  await exports.default.changeWorkspaceMembers(workspaceId, {
    requestId: uuidv7(),
    memberIds: [other],
  })
  await exports.default.changeWorkspaceMembers(workspaceId, {
    requestId: uuidv7(),
    memberIds: [other, agentId],
  })
  await runInDurableObject(stub, async (_o, state) => {
    state.storage.sql.exec(
      'UPDATE workspace_work_schedules SET next_due = ? WHERE schedule_id = ?',
      Date.now() - 1000,
      scheduleId,
    )
  })
  await runInDurableObject(stub, async (o) => o.alarm())
  expect((await exports.default.listWorkSchedules(workspaceId))[0]?.state).toBe('suspended')
  expect(await exports.default.listWorks(workspaceId)).toHaveLength(0)
}, 60000)
