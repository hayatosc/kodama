import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vite-plus/test'
import { memoryDb } from '../../memory/store/db.ts'
import { visibleSkills } from '../../memory/store/skills.service.ts'
import { newAgentId } from '../../testing/management.ts'
import { useMockModel } from '../../testing/rpc.ts'

useMockModel()

describe('agent presets', () => {
  it('lists built-in presets including agent-architect', async () => {
    const presets = await exports.default.listAgentPresets()
    const architect = presets.find((item) => item.id === 'agent-architect')
    expect(architect).toBeDefined()
    expect(architect?.version).toBeGreaterThanOrEqual(1)
    expect(architect?.scheduleSummaries.length).toBeGreaterThanOrEqual(2)
  })

  it('creates an agent from preset with fleet tools, skills, schedules, and slug deduplication', async () => {
    await newAgentId()
    const first = await exports.default.createAgentFromPreset({
      requestId: crypto.randomUUID(),
      presetId: 'agent-architect',
      timezone: 'Asia/Tokyo',
    })
    expect(first.status).toBe('active')
    expect(first.slug).toBe('architect')

    const config = await exports.default.getConfig(first.agentId)
    expect(config.settings.preset).toEqual({ id: 'agent-architect', version: 1 })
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
    expect(config.settings.toolPolicy?.update_agent_config).toBe('ask')
    expect(config.settings.toolPolicy?.inspect_agent).toBe('allow')

    const skills = await visibleSkills(memoryDb(env.MEMORY_DB), first.agentId)
    expect(skills.map((s) => s.name)).toEqual([
      'design-agent',
      'routine-healthcheck',
      'transcript-healthcheck',
    ])

    const schedules = await exports.default.scheduledTasks(first.agentId, { state: 'open' })
    expect(schedules.tasks).toHaveLength(2)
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
    expect(second.slug).toBe('architect-2')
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
    expect(after.settings.preset).toEqual({ id: 'agent-architect', version: 1 })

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
})
