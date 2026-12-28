import { Agent } from '../agent.ts'
import { managementDb } from '../../control-plane/db.ts'
import { createAgentModels } from '../../control-plane/models.ts'
import { currentConfig } from '../../control-plane/workflows/agents.service.ts'
import type { ManagementCall } from '../../control-plane/workflows/agents.service.ts'
import { readWork } from '../../control-plane/workflows/work.service.ts'
import {
  getWork,
  saveWorkSubmission,
  updateWorkStatus,
} from '../../control-plane/work.repository.ts'
import { findAgentById } from '../../control-plane/registry.repository.ts'
import { WORK_ALLOWED_TOOLS } from '../../lib/work-tools.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { workObjectAgentId, workObjectWorkId } from '../../lib/work-object-name.ts'
import { appliedSettings, appliedVersion } from '../runtime/config-apply.ts'
import type { Context } from '@earendil-works/pi-ai'
import type { WorkView } from '../../protocol.ts'
import { toolRefusal } from '../runtime/restrictions.ts'
import { workingExtensionTools } from '../runtime/tool-permissions.ts'

export class WorkObject extends Agent {
  #workspaceId: string | undefined
  #startSerial: Promise<void> = Promise.resolve()

  #call(): ManagementCall {
    return {
      env: this.env,
      db: managementDb(this.env.MANAGEMENT_DB),
      models: createAgentModels(),
      source: 'operator',
      now: Date.now(),
    }
  }

  protected override chatArchiveNamespace(): string {
    const name = this.ctx.id.name
    const workId = name === undefined ? undefined : workObjectWorkId(name)
    return workId === undefined ? this.#workAgentId() : `${this.#workAgentId()}/work/${workId}`
  }

  protected override chatArchiveWorkId(): string | undefined {
    const name = this.ctx.id.name
    return name === undefined ? undefined : workObjectWorkId(name)
  }

  #workAgentId(): string {
    const name = this.ctx.id.name
    if (name === undefined) throw new Error('Work objects are addressed by name')
    return workObjectAgentId(name)
  }

  protected override archivedEntry(): Promise<undefined> {
    return Promise.resolve(undefined)
  }

  protected override async prepare(): Promise<void> {}

  protected override async onIdle(): Promise<void> {}

  protected override archivesPrunedEntries(): boolean {
    return false
  }

  protected override workToolAllowlist(): ReadonlySet<string> {
    return WORK_ALLOWED_TOOLS
  }

  protected override archiveAllowed(): boolean {
    return this.ctx.storage.kv.get<boolean>('work:archiveFenced') !== true
  }

  async fenceWork(): Promise<boolean> {
    if (this.ctx.storage.kv.get<boolean>('work:storageWiped') === true) {
      await this.ctx.storage.deleteAlarm()
      return true
    }
    this.ctx.storage.kv.put('work:archiveFenced', true)
    await this.ctx.storage.deleteAlarm()
    await this.settleArchive()
    await this.cancel()
    return false
  }

  async purgeWorkStorage(): Promise<void> {
    if (this.ctx.storage.kv.get<boolean>('work:storageWiped') === true) return
    this.ctx.storage.kv.put('work:archiveFenced', true)
    await this.ctx.storage.deleteAlarm()
    await this.settleArchive()
    await this.ctx.storage.deleteAll()
    this.ctx.storage.kv.put('work:archiveFenced', true)
    this.ctx.storage.kv.put('work:storageWiped', true)
    await this.ctx.storage.deleteAlarm()
  }

  protected override allowRegistryCatchUp(): boolean {
    return false
  }

  protected override allowMcp(): boolean {
    return false
  }

  protected override workingMemoryWorkspaceId(): string | undefined {
    return this.#workspaceId ?? this.ctx.storage.kv.get<string>('work:workspaceId')
  }

  protected override async reportAppliedConfig(): Promise<void> {}

  async #assertAuthority(): Promise<void> {
    const name = this.ctx.id.name
    if (name === undefined) throw new Error('Work objects are addressed by name')
    const workId = workObjectWorkId(name)
    const agentId = workObjectAgentId(name)
    const call = this.#call()
    const work = await getWork(call.db, workId)
    if (work === undefined || work.assigneeAgentId !== agentId || work.status !== 'running') {
      throw new Error('work_unauthorized')
    }
    const agent = await findAgentById(call.db, agentId)
    if (
      agent === undefined ||
      agent.kind !== 'working' ||
      agent.status !== 'active' ||
      agent.currentVersion !== agent.appliedVersion ||
      (await appliedVersion(this.ctx.storage)) !== agent.appliedVersion
    ) {
      throw new Error('work_unauthorized')
    }
    const source = await this.env.AGENTS.getByName(
      workspaceObjectName(work.workspaceId),
    ).workspaceWorkSource({ messageId: work.sourceMessageId })
    if (
      source === undefined ||
      source.status !== 'active' ||
      !source.memberIds.includes(agentId) ||
      (source.memberGenerations[agentId] ?? 1) !== work.memberGeneration ||
      source.message.actorKind !== 'operator' ||
      source.message.content !== work.sourceContent
    ) {
      throw new Error('work_unauthorized')
    }
  }

  protected override async onToolBlocked(): Promise<void> {
    await this.#failWork('work_tool_forbidden')
  }

  protected override async beforeModelCall(context: Context): Promise<void> {
    await this.invalidateCredentials()
    try {
      await this.#assertAuthority()
    } catch (error) {
      await this.#failWork(error instanceof Error ? error.message : String(error))
      throw error
    }
    const allowed = await this.#effectiveAllowedTools()
    if (context.tools !== undefined) {
      context.tools = context.tools.filter((tool) => allowed.has(tool.name))
    }
    for (let index = 0; index < context.messages.length; index++) {
      const message = context.messages[index]
      if (message?.role !== 'system' || !Array.isArray(message.toolsAdded)) continue
      context.messages[index] = {
        ...message,
        toolsAdded: message.toolsAdded.filter((tool) => allowed.has(tool.name)),
      }
    }
  }

  async #effectiveAllowedTools(): Promise<ReadonlySet<string>> {
    const name = this.ctx.id.name
    if (name !== undefined) {
      const work = await getWork(this.#call().db, workObjectWorkId(name))
      if (work?.allowedTools !== undefined) return new Set(work.allowedTools)
    }
    const stored = this.ctx.storage.kv.get<string>('work:allowedTools')
    if (stored === undefined) return WORK_ALLOWED_TOOLS
    const parsed: unknown = JSON.parse(stored)
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === 'string')
        : [],
    )
  }

  async #failWork(reason: string): Promise<void> {
    const name = this.ctx.id.name
    if (name === undefined) return
    const workId = workObjectWorkId(name)
    const db = this.#call().db
    const work = await getWork(db, workId)
    if (work === undefined || (work.status !== 'running' && work.status !== 'queued')) return
    const saved = await updateWorkStatus(
      db,
      workId,
      work.revision,
      'failed',
      Date.now(),
      undefined,
      reason,
    )
    if (saved) return
    const latest = await getWork(db, workId)
    if (
      latest === undefined ||
      latest.status !== 'running' ||
      work.submissionId !== undefined ||
      latest.submissionId === undefined ||
      latest.revision !== work.revision + 1
    ) {
      return
    }
    await updateWorkStatus(
      db,
      workId,
      latest.revision,
      'failed',
      Date.now(),
      latest.submissionId,
      reason,
    )
  }

  protected override async beforeToolCall(toolName: string): Promise<void> {
    try {
      await this.#assertAuthority()
      if (!WORK_ALLOWED_TOOLS.has(toolName)) throw new Error('work_tool_forbidden')
      const name = this.ctx.id.name
      if (name === undefined) throw new Error('work_tool_forbidden')
      const work = await getWork(this.#call().db, workObjectWorkId(name))
      if (work === undefined) throw new Error('work_tool_forbidden')
      if (work.allowedTools !== undefined && !work.allowedTools.includes(toolName)) {
        throw new Error('work_tool_forbidden')
      }
      const applied = await appliedSettings(this.ctx.storage)
      if (toolRefusal(applied, toolName, 'working') !== undefined) {
        throw new Error('work_tool_forbidden')
      }
    } catch (error) {
      await this.#failWork(error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  async readWork(workspaceId: string, workId: string): Promise<WorkView> {
    const name = this.ctx.id.name
    if (name === undefined) throw new Error('Work objects are addressed by name')
    if (workObjectWorkId(name) !== workId) throw new Error('work_object_mismatch')
    return readWork(this.#call(), workspaceId, workId)
  }

  async startWork(workId: string): Promise<WorkView> {
    const run = this.#startSerial.then(() => this.#startWork(workId))
    this.#startSerial = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async #startWork(workId: string): Promise<WorkView> {
    await this.invalidateCredentials()
    const db = managementDb(this.env.MANAGEMENT_DB)
    const name = this.ctx.id.name
    if (name === undefined) throw new Error('Work objects are addressed by name')
    const agentId = workObjectAgentId(name)
    if (workObjectWorkId(name) !== workId) throw new Error('work_object_mismatch')
    let work = await getWork(db, workId)
    if (work === undefined) throw new TypeError(`Unknown work: ${workId}`)
    if (work.assigneeAgentId !== agentId) throw new Error('work_assignee_mismatch')
    if (work.status === 'completed') return work
    if (work.status === 'running' && work.submissionId !== undefined) return work
    if (work.status !== 'queued' && work.status !== 'running') throw new Error('work_not_startable')
    const source = await this.env.AGENTS.getByName(
      workspaceObjectName(work.workspaceId),
    ).workspaceWorkSource({ messageId: work.sourceMessageId })
    if (
      source === undefined ||
      source.status !== 'active' ||
      !source.memberIds.includes(work.assigneeAgentId) ||
      (source.memberGenerations[work.assigneeAgentId] ?? 1) !== work.memberGeneration ||
      source.message.actorKind !== 'operator' ||
      source.message.content !== work.sourceContent
    ) {
      await updateWorkStatus(
        db,
        workId,
        work.revision,
        'failed',
        Date.now(),
        undefined,
        'work_unauthorized',
      )
      const failed = await getWork(db, workId)
      if (failed === undefined) throw new TypeError(`Unknown work: ${workId}`)
      return failed
    }
    this.#workspaceId = work.workspaceId
    this.ctx.storage.kv.put('work:workspaceId', work.workspaceId)
    const call = this.#call()
    const { row, config } = await currentConfig(call, agentId)
    if (row.status !== 'active' || row.currentVersion !== row.appliedVersion) {
      await updateWorkStatus(
        db,
        workId,
        work.revision,
        'failed',
        Date.now(),
        undefined,
        'work_agent_unavailable',
      )
      const failed = await getWork(db, workId)
      if (failed === undefined) throw new TypeError(`Unknown work: ${workId}`)
      return failed
    }
    const allowedTools =
      work.allowedTools === undefined ? WORK_ALLOWED_TOOLS : new Set(work.allowedTools)
    this.ctx.storage.kv.put('work:allowedTools', JSON.stringify([...allowedTools]))
    const tools = config.settings.tools.filter((tool) => allowedTools.has(tool))
    const toolPolicy = Object.fromEntries(
      Object.entries(config.settings.toolPolicy ?? {}).filter(
        ([tool]) => allowedTools.has(tool) || workingExtensionTools.has(tool),
      ),
    )
    for (const tool of workingExtensionTools) {
      if (!allowedTools.has(tool)) toolPolicy[tool] = 'deny'
    }
    const targetSettings = { ...config.settings, tools, toolPolicy, mcp: [] }
    const applied = await this.applyConfig({
      agentId,
      version: config.version,
      settings: targetSettings,
    })
    const staleMatches =
      applied.state === 'stale' &&
      JSON.stringify(await appliedSettings(this.ctx.storage)) === JSON.stringify(targetSettings)
    if (applied.state !== 'applied' && !staleMatches) {
      await updateWorkStatus(
        db,
        workId,
        work.revision,
        'failed',
        Date.now(),
        undefined,
        'work_config_unavailable',
      )
      const failed = await getWork(db, workId)
      if (failed === undefined) throw new TypeError(`Unknown work: ${workId}`)
      return failed
    }
    const saveMemory = await this.prepareMemory(targetSettings)
    saveMemory?.()
    const started = await updateWorkStatus(db, workId, work.revision, 'running', Date.now())
    if (!started) {
      const current = await getWork(db, workId)
      if (current === undefined) throw new TypeError(`Unknown work: ${workId}`)
      if (current.status === 'running' && current.submissionId !== undefined) return current
      if (current.status === 'completed' || current.status === 'failed') return current
      if (current.status !== 'running') throw new Error('work_conflict')
      work = current
    }
    try {
      const content = [
        `Work: ${work.title}`,
        `Source message (operator request):\n${work.sourceContent}`,
        `Context (selected by operator):\n${work.context}`,
      ].join('\n\n')
      const submission = await this.submitWorkInput(`work-${work.workId}`, content, {
        workId: work.workId,
        workspaceId: work.workspaceId,
        sourceMessageId: work.sourceMessageId,
        assigneeAgentId: work.assigneeAgentId,
      })
      const current = await getWork(db, workId)
      if (current === undefined) throw new TypeError(`Unknown work: ${workId}`)
      if (current.submissionId === submission.id) return current
      const saved = await saveWorkSubmission(
        db,
        workId,
        current.revision,
        submission.id,
        Date.now(),
      )
      const latest = await getWork(db, workId)
      if (latest === undefined) throw new TypeError(`Unknown work: ${workId}`)
      if (latest.status !== 'running') return latest
      if (latest.submissionId !== undefined) return latest
      if (!saved) throw new Error('work_conflict')
    } catch (error) {
      const current = await getWork(db, workId)
      if (
        current !== undefined &&
        current.status === 'running' &&
        current.submissionId === undefined
      ) {
        await updateWorkStatus(
          db,
          workId,
          current.revision,
          'failed',
          Date.now(),
          undefined,
          error instanceof Error ? error.message : String(error),
        )
      }
      throw error
    }
    return await readWork(this.#call(), work.workspaceId, workId)
  }
}
