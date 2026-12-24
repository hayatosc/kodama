import { Agent } from '../agent.ts'
import { managementDb } from '../../control-plane/db.ts'
import { createAgentModels } from '../../control-plane/models.ts'
import { currentConfig } from '../../control-plane/workflows/agents.service.ts'
import type { ManagementCall } from '../../control-plane/workflows/agents.service.ts'
import { readWork } from '../../control-plane/workflows/work.service.ts'
import { getWork, updateWorkStatus } from '../../control-plane/work.repository.ts'
import { findAgentById } from '../../control-plane/registry.repository.ts'
import { WORK_ALLOWED_TOOLS } from '../../lib/work-tools.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { workObjectAgentId, workObjectWorkId } from '../../lib/work-object-name.ts'
import { appliedSettings, appliedVersion } from '../runtime/config-apply.ts'
import type { WorkView } from '../../protocol.ts'

export class WorkObject extends Agent {
  #workspaceId: string | undefined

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
    if (work === undefined || work.assigneeAgentId !== agentId) throw new Error('work_unauthorized')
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

  protected override beforeModelCall(): Promise<void> {
    return this.#assertAuthority()
  }

  protected override async beforeToolCall(toolName: string): Promise<void> {
    await this.#assertAuthority()
    if (!WORK_ALLOWED_TOOLS.has(toolName)) throw new Error('work_tool_forbidden')
    const applied = await appliedSettings(this.ctx.storage)
    if (applied === undefined || !applied.tools.includes(toolName)) {
      throw new Error('work_tool_forbidden')
    }
  }

  async readWork(workspaceId: string, workId: string): Promise<WorkView> {
    const name = this.ctx.id.name
    if (name === undefined) throw new Error('Work objects are addressed by name')
    if (workObjectWorkId(name) !== workId) throw new Error('work_object_mismatch')
    return readWork(this.#call(), workspaceId, workId)
  }

  async startWork(workId: string): Promise<WorkView> {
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
    const tools = config.settings.tools.filter((tool) => WORK_ALLOWED_TOOLS.has(tool))
    const toolPolicy = Object.fromEntries(
      Object.entries(config.settings.toolPolicy ?? {}).filter(([tool]) =>
        WORK_ALLOWED_TOOLS.has(tool),
      ),
    )
    const targetSettings = { ...config.settings, tools, toolPolicy }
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
      await updateWorkStatus(db, workId, current.revision, 'running', Date.now(), submission.id)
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
    const final = await getWork(db, workId)
    if (final === undefined) throw new TypeError(`Unknown work: ${workId}`)
    return {
      ...final,
      workspaceStatus: source.status,
      workspaceLink: `/workspaces/${work.workspaceId}`,
    }
  }
}
