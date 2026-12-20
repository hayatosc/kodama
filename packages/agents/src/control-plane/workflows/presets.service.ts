import { readSkill, writeSkill } from '../../memory/store/skills.service.ts'
import { memoryDb } from '../../memory/store/db.ts'
import type { AgentEnv } from '../../env.ts'
import type {
  AgentSettings,
  AgentSummary,
  ApplyAgentPresetRequest,
  ApplyAgentPresetResult,
  CreateAgentFromPresetRequest,
} from '../../protocol.ts'
import { findAgentPreset, type AgentPreset } from '../presets/index.ts'
import { defaultAgentSettings, parseSettings } from '../config.ts'
import { findAgentBySlug } from '../registry.repository.ts'
import { agentRow } from '../registry.service.ts'
import { createAgent, getConfig, updateConfig, type ManagementCall } from './agents.service.ts'

export function resolveTimezone(timezone?: string): string {
  if (!timezone) return 'UTC'
  try {
    Intl.DateTimeFormat(undefined, { timeZone: timezone })
    return timezone
  } catch {
    return 'UTC'
  }
}

async function resolveAvailableSlug(
  call: ManagementCall,
  requested: string | undefined,
  fallback: string,
): Promise<string> {
  if (requested !== undefined) return requested
  if (!(await findAgentBySlug(call.db, fallback))) return fallback
  for (let suffix = 2; suffix <= 99; suffix++) {
    const candidate = `${fallback.slice(0, 44)}-${suffix}`
    if (!(await findAgentBySlug(call.db, candidate))) return candidate
  }
  return `${fallback.slice(0, 39)}-${String(call.now).slice(-8)}`
}

function buildPresetSettings(
  call: ManagementCall,
  env: AgentEnv,
  preset: AgentPreset,
  base?: AgentSettings,
): AgentSettings {
  if (preset.kind === 'dedicated') {
    if (!base)
      throw new TypeError('Dedicated presets require an existing dedicated agent configuration')
    return parseSettings(call.models, {
      ...base,
      systemPrompt: preset.systemPrompt,
      thinkingLevel: base.thinkingLevel,
      tools: [],
      sharedSpaces: [],
      memoryPolicy: { extract: false, remember: false },
      preset: { id: preset.id, version: preset.version },
    })
  }
  const defaults = base ?? defaultAgentSettings(env, preset.permissions ?? 'standard')
  const mergedTools = [...new Set([...defaults.tools, ...(preset.extraTools ?? [])])]
  const mergedToolPolicy = {
    ...defaults.toolPolicy,
    ...preset.toolPolicyOverrides,
  }
  return parseSettings(call.models, {
    ...defaults,
    systemPrompt: preset.systemPrompt,
    description: preset.description,
    labels: [...new Set([...(base?.labels ?? []), ...preset.labels])],
    ...(preset.thinkingLevel !== undefined && base === undefined
      ? { thinkingLevel: preset.thinkingLevel }
      : {}),
    tools: mergedTools,
    toolPolicy: mergedToolPolicy,
    preset: { id: preset.id, version: preset.version },
  })
}

async function syncPresetSkills(
  env: AgentEnv,
  agentId: string,
  preset: AgentPreset,
  now: number,
  requestKey: string,
): Promise<number> {
  const db = memoryDb(env.MEMORY_DB)
  let written = 0
  for (const skill of preset.skills) {
    let synced = false
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await readSkill(db, agentId, skill.name)
      if (
        existing !== undefined &&
        existing.status === 'active' &&
        existing.description === skill.description.trim() &&
        existing.body === skill.body.trim()
      ) {
        synced = true
        break
      }
      const opSuffix = attempt === 0 ? requestKey : `${requestKey}:r${attempt}`
      const outcome = await writeSkill(
        db,
        {
          opId: `preset:${agentId}:${preset.id}:v${preset.version}:${skill.name}:${opSuffix}`,
          jobId: `preset:${requestKey}`,
          runId: `preset:${requestKey}`,
          actor: 'system:preset',
          now,
        },
        {
          agentId,
          name: skill.name,
          description: skill.description,
          body: skill.body,
          evidence: `Seeded by agent preset ${preset.id}@v${preset.version}`,
          ...(existing === undefined ? {} : { revision: existing.revision }),
        },
      )
      if (outcome.status === 'applied') {
        written += 1
        synced = true
        break
      }
      if (outcome.status !== 'conflict') {
        throw new Error(`Failed to sync preset skill ${skill.name}: ${outcome.status}`)
      }
    }
    if (!synced) {
      throw new Error(`Failed to sync preset skill ${skill.name}: revision conflict`)
    }
  }
  return written
}

async function syncPresetSchedules(
  env: AgentEnv,
  objectName: string,
  preset: AgentPreset,
  timezone: string,
  deferActivation = false,
): Promise<{ seeded: number; deferredTaskIds: string[] }> {
  if (preset.schedules.length === 0) return { seeded: 0, deferredTaskIds: [] }
  const tasks = preset.schedules.map((item) => ({
    key: `preset:${preset.id}:${item.key}`,
    schedule:
      item.schedule.kind === 'cron'
        ? { kind: 'cron' as const, expression: item.schedule.expression, timezone }
        : { kind: 'interval' as const, every_seconds: item.schedule.every_seconds },
    instruction: item.instruction,
    sessionMode: item.sessionMode ?? 'new',
  }))
  const result = await env.AGENTS.getByName(objectName).seedScheduledTasks(
    tasks,
    deferActivation ? { deferActivation: true } : undefined,
  )
  return { seeded: result.seeded, deferredTaskIds: result.deferredTaskIds ?? [] }
}

export async function createAgentFromPreset(
  call: ManagementCall,
  env: AgentEnv,
  request: CreateAgentFromPresetRequest,
): Promise<AgentSummary> {
  const preset = findAgentPreset(request.presetId)
  if (!preset) throw new TypeError(`Unknown agent preset: ${request.presetId}`)
  if (preset.kind !== 'working') {
    throw new TypeError(
      `Dedicated preset ${preset.id} is provisioned automatically by the workspace`,
    )
  }
  const timezone = resolveTimezone(request.timezone)
  const slug = await resolveAvailableSlug(call, request.slug, preset.defaultSlug ?? preset.id)
  const settings = buildPresetSettings(call, env, preset)
  const created = await createAgent(call, {
    requestId: request.requestId,
    displayName: request.displayName ?? preset.displayName,
    slug,
    settings,
  })
  const row = await agentRow(call.db, created.agentId)
  await syncPresetSkills(env, created.agentId, preset, call.now, request.requestId)
  await syncPresetSchedules(env, row.objectName, preset, timezone)
  return created
}

export async function applyAgentPreset(
  call: ManagementCall,
  env: AgentEnv,
  agentId: string,
  request: ApplyAgentPresetRequest,
): Promise<ApplyAgentPresetResult> {
  const preset = findAgentPreset(request.presetId)
  if (!preset) throw new TypeError(`Unknown agent preset: ${request.presetId}`)
  const row = await agentRow(call.db, agentId)
  if (row.kind !== preset.kind) {
    throw new TypeError(`Preset ${preset.id} requires a ${preset.kind} agent`)
  }
  if (row.status === 'deleting' || row.status === 'deleted') {
    throw new TypeError('Cannot apply preset to a deleted agent')
  }
  const timezone = resolveTimezone(request.timezone)
  const current = await getConfig(call, agentId)
  const nextSettings = buildPresetSettings(call, env, preset, current.settings)
  // Sync idempotent skills and schedules before committing the config version so a transient
  // sync failure never leaves a half-applied preset version behind. Keep seeded schedules paused
  // until the target has schedule_task applied so an early tick cannot fail with schedule_disabled.
  const scheduleReady =
    row.appliedVersion === row.currentVersion &&
    current.settings.tools.includes('schedule_task') &&
    current.settings.toolPolicy?.schedule_task !== 'deny'
  const skillsWritten = await syncPresetSkills(env, agentId, preset, call.now, request.requestId)
  const { seeded: schedulesSeeded, deferredTaskIds } = await syncPresetSchedules(
    env,
    row.objectName,
    preset,
    timezone,
    !scheduleReady,
  )
  const config = await updateConfig(call, agentId, {
    requestId: request.requestId,
    settings: nextSettings,
    expectedVersion: current.version,
    comment: `Apply preset ${preset.id}@v${preset.version}`,
  })
  if (deferredTaskIds.length > 0 && config.apply.state === 'applied') {
    const stub = env.AGENTS.getByName(row.objectName)
    for (const taskId of deferredTaskIds) {
      await stub.manageScheduledTask({
        sourceKey: `preset:${preset.id}:activate`,
        operation: 'resume',
        taskId,
      })
    }
  }
  const refreshed = await agentRow(call.db, agentId)
  return {
    agent: {
      agentId: refreshed.agentId,
      kind: refreshed.kind,
      displayName: refreshed.displayName,
      ...(refreshed.slug === null ? {} : { slug: refreshed.slug }),
      status: refreshed.status,
      desiredVersion: refreshed.currentVersion,
      appliedVersion: refreshed.appliedVersion,
      pending: refreshed.appliedVersion < refreshed.currentVersion,
      ...(refreshed.purgeAfter === null ? {} : { purgeAfter: refreshed.purgeAfter }),
      createdAt: refreshed.createdAt,
      updatedAt: refreshed.updatedAt,
    },
    config,
    skillsWritten,
    schedulesSeeded,
  }
}
