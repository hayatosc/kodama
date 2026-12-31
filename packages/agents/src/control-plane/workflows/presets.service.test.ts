import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { MEMORY_AGENT_ID } from '../../memory/jobs.ts'
import { describe, expect, it } from 'vite-plus/test'
import { memoryDb } from '../../memory/store/db.ts'
import { visibleSkills } from '../../memory/store/skills.service.ts'
import { newAgentId } from '../../testing/management.ts'
import { useMockModel } from '../../testing/rpc.ts'

useMockModel()

describe('agent presets', () => {
  it('lists built-in presets including agent-architect and memory-agent', async () => {
    const presets = await exports.default.listAgentPresets()
    const architect = presets.find((item) => item.id === 'agent-architect')
    const memory = presets.find((item) => item.id === 'memory-agent')
    expect(architect?.kind).toBe('working')
    expect(architect?.version).toBeGreaterThanOrEqual(1)
    expect(architect?.scheduleSummaries.length).toBeGreaterThanOrEqual(2)
    expect(memory?.kind).toBe('dedicated')
    expect(memory?.version).toBeGreaterThanOrEqual(1)
  })

  it('seeds memory-agent with preset metadata, blocks duplicate creation, and allows dedicated preset sync', async () => {
    await newAgentId()
    const memoryConfig = await exports.default.getConfig(MEMORY_AGENT_ID)
    expect(memoryConfig.settings.preset).toEqual({ id: 'memory-agent', version: 1 })

    await expect(
      Promise.resolve(
        exports.default.createAgentFromPreset({
          requestId: crypto.randomUUID(),
          presetId: 'memory-agent',
        }),
      ),
    ).rejects.toThrow(/Dedicated preset/)

    const synced = await exports.default.applyAgentPreset(MEMORY_AGENT_ID, {
      requestId: crypto.randomUUID(),
      presetId: 'memory-agent',
    })
    expect(synced.config.version).toBeGreaterThan(memoryConfig.version)
    const syncedConfig = await exports.default.getConfig(MEMORY_AGENT_ID)
    expect(syncedConfig.settings.preset).toEqual({ id: 'memory-agent', version: 1 })
    expect(syncedConfig.settings.model).toEqual(memoryConfig.settings.model)
  })

  it('creates an agent from preset with fleet tools, skills, schedules, and independent identities', async () => {
    await newAgentId()
    const first = await exports.default.createAgentFromPreset({
      requestId: crypto.randomUUID(),
      presetId: 'agent-architect',
      timezone: 'Asia/Tokyo',
    })
    expect(first.status).toBe('active')
    expect(first.displayName).toBeTruthy()
    expect(first.avatar).toEqual({ color: 'yellow', plumage: 'capped', accessory: 'mortarboard' })

    const config = await exports.default.getConfig(first.agentId)
    expect(config.settings.preset).toEqual({ id: 'agent-architect', version: 3 })
    expect(config.settings.tools).toEqual(
      expect.arrayContaining([
        'create_agent',
        'inspect_agent',
        'read_agent_transcript',
        'update_agent_config',
        'write_agent_skill',
        'manage_agent_schedule',
      ]),
    )
    expect(config.settings.toolPolicy?.update_agent_config).toBe('auto')
    expect(config.settings.toolPolicy?.inspect_agent).toBe('allow')

    const skills = await visibleSkills(memoryDb(env.MEMORY_DB), first.agentId)
    expect(skills.map((s) => s.name)).toEqual([
      'design-agent',
      'routine-healthcheck',
      'transcript-healthcheck',
    ])

    const schedules = await exports.default.scheduledTasks(first.agentId, { state: 'open' })
    expect(schedules.tasks).toHaveLength(2)
    expect(schedules.tasks.map((task) => task.title)).toEqual(
      expect.arrayContaining(['会話を見直して改善点を探す', '予約の実行状況と残り回数を確認する']),
    )
    expect(config.settings.description).toContain('エージェントの作成')
    expect(
      schedules.tasks.every(
        (task) => task.rule.kind === 'cron' && task.rule.timezone === 'Asia/Tokyo',
      ),
    ).toBe(true)

    const second = await exports.default.createAgentFromPreset({
      requestId: crypto.randomUUID(),
      presetId: 'agent-architect',
      timezone: 'Invalid/Zone',
    })
    expect(second.agentId).not.toBe(first.agentId)
    expect(second.displayName).toBe(first.displayName)
    const secondSchedules = await exports.default.scheduledTasks(second.agentId, { state: 'open' })
    expect(
      secondSchedules.tasks.every(
        (task) => task.rule.kind === 'cron' && task.rule.timezone === 'UTC',
      ),
    ).toBe(true)
  })

  it('applies and upgrades a preset on an existing agent idempotently without duplicating schedules', async () => {
    const id = await newAgentId()
    const before = await exports.default.getConfig(id)

    const applied = await exports.default.applyAgentPreset(id, {
      requestId: crypto.randomUUID(),
      presetId: 'agent-architect',
      timezone: 'Asia/Tokyo',
    })
    expect(applied.config.version).toBe(before.version + 1)
    expect(applied.skillsWritten).toBe(3)
    expect(applied.schedulesSeeded).toBe(2)

    const after = await exports.default.getConfig(id)
    expect(after.settings.model).toEqual(before.settings.model)
    expect(after.settings.preset).toEqual({ id: 'agent-architect', version: 3 })

    const reapplied = await exports.default.applyAgentPreset(id, {
      requestId: crypto.randomUUID(),
      presetId: 'agent-architect',
      timezone: 'Asia/Tokyo',
    })
    expect(reapplied.skillsWritten).toBe(0)
    expect(reapplied.schedulesSeeded).toBe(0)
    const schedules = await exports.default.scheduledTasks(id, { state: 'open' })
    expect(schedules.tasks).toHaveLength(2)
  })

  it('revives cancelled or exhausted preset schedules and converges changed arguments under the same key', async () => {
    const id = await newAgentId()
    const stub = env.AGENTS.getByName(id)

    await exports.default.applyAgentPreset(id, {
      requestId: crypto.randomUUID(),
      presetId: 'agent-architect',
      timezone: 'Asia/Tokyo',
    })
    const initial = await exports.default.scheduledTasks(id, { state: 'open' })
    expect(initial.tasks).toHaveLength(2)
    const cancelledId = initial.tasks[0]?.taskId
    if (!cancelledId) throw new Error('Expected seeded task')

    // Cancel one seeded schedule, then re-apply the same preset
    const cancelResult = await stub.manageScheduledTask({
      sourceKey: crypto.randomUUID(),
      operation: 'cancel',
      taskId: cancelledId,
    })
    expect(cancelResult.status).toBe('cancelled')
    expect((await exports.default.scheduledTasks(id, { state: 'open' })).tasks).toHaveLength(1)

    const revived = await exports.default.applyAgentPreset(id, {
      requestId: crypto.randomUUID(),
      presetId: 'agent-architect',
      timezone: 'Asia/Tokyo',
    })
    expect(revived.schedulesSeeded).toBe(1)
    const afterRevive = await exports.default.scheduledTasks(id, { state: 'open' })
    expect(afterRevive.tasks).toHaveLength(2)

    // Re-apply with a different timezone (changed schedule arguments under the same keys)
    const updatedTz = await exports.default.applyAgentPreset(id, {
      requestId: crypto.randomUUID(),
      presetId: 'agent-architect',
      timezone: 'America/New_York',
    })
    expect(updatedTz.schedulesSeeded).toBe(2)
    const afterTz = await exports.default.scheduledTasks(id, { state: 'open' })
    expect(afterTz.tasks).toHaveLength(2)
    expect(
      afterTz.tasks.every(
        (task) => task.rule.kind === 'cron' && task.rule.timezone === 'America/New_York',
      ),
    ).toBe(true)

    // Direct re-seed with updated instruction/interval and after execution budget exhaustion
    const firstSeed = await stub.seedScheduledTasks([
      {
        key: 'preset:test:check',
        schedule: { kind: 'interval', every_seconds: 3600 },
        instruction: 'v1 check',
      },
    ])
    expect(firstSeed).toEqual({ seeded: 1, skipped: 0 })

    const updatedSeed = await stub.seedScheduledTasks([
      {
        key: 'preset:test:check',
        schedule: { kind: 'interval', every_seconds: 7200 },
        instruction: 'v2 check',
      },
    ])
    expect(updatedSeed).toEqual({ seeded: 1, skipped: 0 })
    const afterUpdate = (await exports.default.scheduledTasks(id, { state: 'open' })).tasks.find(
      (task) => task.instruction === 'v2 check',
    )
    expect(afterUpdate?.rule).toMatchObject({ kind: 'interval', every: 7_200_000 })

    // Simulate execution budget exhaustion on the seeded task
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE kodama_scheduled_tasks SET executions = 100, state = 'completed', next_due = NULL WHERE source_task = 'preset:test:check'",
      )
    })
    const revivedExhausted = await stub.seedScheduledTasks([
      {
        key: 'preset:test:check',
        schedule: { kind: 'interval', every_seconds: 7200 },
        instruction: 'v2 check',
      },
    ])
    expect(revivedExhausted).toEqual({ seeded: 1, skipped: 0 })
    const reopened = (await exports.default.scheduledTasks(id, { state: 'open' })).tasks.find(
      (task) => task.instruction === 'v2 check',
    )
    expect(reopened?.state).toBe('active')
    expect(reopened?.nextDue).toEqual(expect.any(Number))
  })

  it('keeps preset schedules paused without schedule_task and activates them once enabled', async () => {
    await newAgentId()
    const created = await exports.default.createAgent({
      requestId: 'create-no-schedule',
      displayName: 'No Schedule Agent',
      settings: {
        schemaVersion: 1,
        model: { provider: 'openai', modelId: 'gpt-6-luna' },
        thinkingLevel: 'medium',
        systemPrompt: 'Base prompt',
        tools: ['current_time', 'send_outbox'],
        sharedSpaces: [],
        memoryPolicy: { extract: true, remember: true },
        toolPolicy: {},
      },
    })

    const applied = await exports.default.applyAgentPreset(created.agentId, {
      requestId: 'apply-architect-no-schedule',
      presetId: 'agent-architect',
      timezone: 'Asia/Tokyo',
    })
    expect(applied.schedulesSeeded).toBe(2)

    const beforeEnable = await exports.default.scheduledTasks(created.agentId, { state: 'open' })
    expect(beforeEnable.tasks).toHaveLength(2)
    expect(beforeEnable.tasks.every((task) => task.state === 'paused')).toBe(true)
    expect(beforeEnable.tasks.every((task) => task.nextDue === undefined)).toBe(true)

    const currentConfig = await exports.default.getConfig(created.agentId)
    await exports.default.updateConfig(created.agentId, {
      requestId: 'enable-schedule-task',
      expectedVersion: currentConfig.version,
      settings: {
        ...currentConfig.settings,
        tools: [...currentConfig.settings.tools, 'schedule_task'],
      },
    })

    const afterEnable = await exports.default.scheduledTasks(created.agentId, { state: 'open' })
    expect(afterEnable.tasks).toHaveLength(2)
    expect(afterEnable.tasks.every((task) => task.state === 'active')).toBe(true)
    expect(afterEnable.tasks.every((task) => typeof task.nextDue === 'number')).toBe(true)

    // Manually pausing one task must be preserved across later config updates and preset re-apply.
    const manualTarget = afterEnable.tasks[0]
    expect(manualTarget).toBeDefined()
    if (!manualTarget) return
    const stub = env.AGENTS.getByName(created.agentId)
    await stub.manageScheduledTask({
      sourceKey: 'test:manual-pause',
      operation: 'pause',
      taskId: manualTarget.taskId,
    })

    await exports.default.applyAgentPreset(created.agentId, {
      requestId: 'reapply-architect-after-manual-pause',
      presetId: 'agent-architect',
      timezone: 'Asia/Tokyo',
    })
    const afterReapply = await exports.default.scheduledTasks(created.agentId, { state: 'open' })
    expect(afterReapply.tasks.find((task) => task.taskId === manualTarget.taskId)?.state).toBe(
      'paused',
    )
  })
})
