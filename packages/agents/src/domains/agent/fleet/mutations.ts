import { auditByOpId } from '../../registry/audit.ts'
import { managementDb } from '../../registry/db.ts'
import { getConfig } from '../../registry/agents.ts'
import { sha256Hex } from '../../../shared/hash.ts'
import { stableArgsJson } from '../../../shared/stable-args-json.ts'
import { memoryDb } from '../../memory/store/db.ts'
import { readSkill } from '../../memory/store/skills.ts'
import { appliedResult } from '../../memory/store/statements.ts'
import type { AgentSettings } from '../../../protocol.ts'
import type { UpdateAgentConfigInput } from '../../capabilities/fleet.ts'
import { isRegisteredTool } from '../../capabilities/index.ts'
import { parseInput } from '../../../protocol/validation/common.ts'
import {
  FLEET_TOOL_SET,
  ManageScheduleToolSchema,
  UpdateConfigToolSchema,
  WriteSkillToolSchema,
} from './constants.ts'
import { managementCall, resolveWorkingTarget, type FleetEnv } from './target.ts'

function buildUpdatedSettings(
  current: AgentSettings,
  input: UpdateAgentConfigInput,
): { next: AgentSettings; changedFields: string[] } {
  const changedFields: string[] = []
  const next: AgentSettings = {
    ...current,
    ...(current.toolPolicy ? { toolPolicy: { ...current.toolPolicy } } : {}),
  }
  if (input.displayName !== undefined) changedFields.push(`表示名 → ${input.displayName}`)
  if (input.systemPrompt !== undefined) {
    next.systemPrompt = input.systemPrompt
    changedFields.push('指示文')
  }
  if (input.description !== undefined) {
    next.description = input.description
    changedFields.push('説明')
  }
  if (input.labels !== undefined) {
    next.labels = [...new Set(input.labels)]
    changedFields.push('ラベル')
  }
  if (input.tools !== undefined) {
    const mcpNames = new Set(current.mcp?.map((m) => m.modelName) ?? [])
    for (const tool of input.tools) {
      if (FLEET_TOOL_SET.has(tool) && !current.tools.includes(tool)) {
        throw new TypeError(`Cannot grant fleet-management tool via update_agent_config: ${tool}`)
      }
      if (!isRegisteredTool(tool) && !mcpNames.has(tool)) {
        throw new TypeError(`Unknown tool: ${tool}`)
      }
    }
    next.tools = [...new Set(input.tools)]
    changedFields.push('ツール構成')
  }
  if (input.toolPolicy !== undefined) {
    next.toolPolicy = { ...next.toolPolicy, ...input.toolPolicy }
    changedFields.push('ツール確認ポリシー')
  }
  if (input.choices) {
    if (changedFields.length)
      throw new TypeError('Instruction choices cannot include other changes')
    changedFields.push('指示文に追記')
  }
  if (changedFields.length === 0) {
    throw new TypeError(
      'update_agent_config requires at least one change (displayName, systemPrompt, description, labels, tools, or toolPolicy)',
    )
  }
  return { next, changedFields }
}

export async function planUpdateConfig(
  env: FleetEnv,
  callerId: string,
  value: unknown,
  taskId: string,
) {
  const input = parseInput(UpdateConfigToolSchema, value)
  const row = await resolveWorkingTarget(env, input.target)
  if (row.agentId === callerId) {
    throw new TypeError('update_agent_config cannot modify the calling agent itself')
  }
  const requestId = `fleet-cfg-${(await sha256Hex(`${callerId}:${taskId}`)).slice(0, 44)}`
  const existingAudit = await auditByOpId(
    managementDb(env.MANAGEMENT_DB),
    `agent.config:${row.agentId}:${requestId}`,
  )
  if (existingAudit) {
    return { committed: true as const, requestId, row }
  }
  const call = managementCall(env)
  const current = await getConfig(call, row.agentId)
  if (current.version !== input.expectedVersion) {
    throw new TypeError(
      `version_conflict: target agent is at version ${current.version}, expected ${input.expectedVersion}`,
    )
  }
  const { next, changedFields } = buildUpdatedSettings(current.settings, input)
  const rename =
    input.displayName === undefined
      ? undefined
      : {
          expectedDisplayName: row.displayName,
          displayName: input.displayName,
        }
  const binding = await sha256Hex(
    stableArgsJson({
      op: 'update_agent_config',
      ...(rename && { rename }),
      targetId: row.agentId,
      expectedVersion: current.version,
      ...(input.choices && { choices: input.choices, displayName: row.displayName }),
      next,
    }),
  )
  return {
    committed: false as const,
    requestId,
    row,
    next,
    rename,
    expectedVersion: current.version,
    reason: input.reason,
    choices: input.choices,
    binding,
    detail: `${row.displayName} の設定を更新（${changedFields.join('・')}）: ${input.reason}`,
  }
}

export async function planWriteSkill(
  env: FleetEnv,
  callerId: string,
  value: unknown,
  taskId: string,
) {
  const input = parseInput(WriteSkillToolSchema, value)
  const row = await resolveWorkingTarget(env, input.target)
  if (row.agentId === callerId) {
    throw new TypeError('write_agent_skill cannot modify the calling agent itself')
  }
  const opId = `fleet-skill-${(await sha256Hex(`${callerId}:${taskId}`)).slice(0, 44)}`
  const db = memoryDb(env.MEMORY_DB)
  const existingOutcome = await appliedResult(db, opId)
  if (existingOutcome !== undefined) {
    return {
      committed: true as const,
      row,
      input,
      opId,
      outcome: { ...existingOutcome, replayed: true },
    }
  }
  const current = await readSkill(db, row.agentId, input.name)
  if (input.expectedRevision !== undefined && current?.revision !== input.expectedRevision) {
    throw new TypeError(
      `skill_conflict: expected revision ${input.expectedRevision}, found ${current?.revision ?? 'none'}`,
    )
  }
  if (input.expectedRevision === undefined && current !== undefined) {
    throw new TypeError(
      `skill_conflict: skill ${input.name} already exists at revision ${current.revision}; pass expectedRevision to update it`,
    )
  }
  const binding = await sha256Hex(
    stableArgsJson({
      op: 'write_agent_skill',
      targetId: row.agentId,
      name: input.name,
      description: input.description,
      body: input.body,
      expectedRevision: input.expectedRevision ?? null,
    }),
  )
  const verb = current === undefined ? '追加' : '更新'
  return {
    committed: false as const,
    row,
    input,
    opId,
    binding,
    detail: `${row.displayName} にスキル「${input.name}」を${verb}: ${input.description}`,
  }
}

export async function planManageSchedule(
  env: FleetEnv,
  callerId: string,
  value: unknown,
  taskId: string,
) {
  const input = parseInput(ManageScheduleToolSchema, value)
  const row = await resolveWorkingTarget(env, input.target)
  if (row.agentId === callerId) {
    throw new TypeError('manage_agent_schedule cannot modify the calling agent itself')
  }
  if (input.operation === 'create') {
    if (!input.schedule || !input.instruction) {
      throw new TypeError('manage_agent_schedule create requires schedule and instruction')
    }
  } else if (!input.taskId) {
    throw new TypeError(`manage_agent_schedule ${input.operation} requires taskId`)
  }
  const sourceKey = `fleet-sched-${(await sha256Hex(`${callerId}:${taskId}`)).slice(0, 44)}`
  const binding = await sha256Hex(
    stableArgsJson({
      op: 'manage_agent_schedule',
      targetId: row.agentId,
      operation: input.operation,
      taskId: input.taskId ?? null,
      schedule: input.schedule ?? null,
      instruction: input.instruction ?? null,
      sessionMode: input.sessionMode ?? null,
    }),
  )
  const opWord = {
    create: '追加',
    pause: '一時停止',
    resume: '再開',
    edit: '変更',
    cancel: '解除',
  }[input.operation]
  return {
    row,
    input,
    sourceKey,
    binding,
    detail: `${row.displayName} の定期実行を${opWord}: ${input.reason}`,
  }
}

export async function checkFleetMutation(
  env: FleetEnv,
  callerId: string,
  toolName: string,
  args: unknown,
  taskId: string,
): Promise<{
  detail: string
  binding: string
  committed: boolean
  elevation?: boolean
}> {
  if (toolName === 'update_agent_config') {
    const plan = await planUpdateConfig(env, callerId, args, taskId)
    if (plan.committed) {
      return { detail: 'This config update was already applied.', binding: '', committed: true }
    }
    return {
      detail: plan.detail,
      binding: plan.binding,
      committed: false,
      elevation: true,
    }
  }
  if (toolName === 'write_agent_skill') {
    const plan = await planWriteSkill(env, callerId, args, taskId)
    if (plan.committed) {
      return { detail: 'This skill update was already applied.', binding: '', committed: true }
    }
    return {
      detail: plan.detail,
      binding: plan.binding,
      committed: false,
      elevation: true,
    }
  }
  if (toolName === 'manage_agent_schedule') {
    const plan = await planManageSchedule(env, callerId, args, taskId)
    return { detail: plan.detail, binding: plan.binding, committed: false, elevation: true }
  }
  throw new TypeError(`Unknown fleet mutation tool: ${toolName}`)
}
