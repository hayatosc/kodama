import type { AgentEnv } from '../../../env.ts'
import type { ManagementCall } from '../../registry/call.ts'
import { managementDb } from '../../registry/db.ts'
import type { WorkRecord } from '../../registry/work-db.ts'
import {
  getWork,
  saveWorkSubmission,
  updateWorkStatus,
  updateWorkStatusGuarded,
} from '../../registry/work-db.ts'
import {
  workspaceObjectName,
  workObjectAgentId,
  workObjectWorkId,
} from '../../../protocol/object-names.ts'
import type { WorkView } from '../../../protocol.ts'
import { readWork } from './flow.ts'

interface WorkStartDeps {
  ctx: DurableObjectState
  env: AgentEnv
  call: () => ManagementCall
  invalidateCredentials: () => Promise<void>
  setWorkspaceId: (workspaceId: string) => void
  applyWorkConfig: (
    work: WorkRecord,
    deferPending?: boolean,
  ) => Promise<{ ok: true } | { ok: false; error: string }>
  workPromptContent: (work: WorkRecord, retry: boolean) => Promise<string>
  link: (work: WorkRecord) => Promise<void>
  nextCancelEpoch: () => number
  submitWorkInput: (
    requestId: string,
    content: string,
    data: Record<string, unknown>,
  ) => Promise<{ id: number }>
}

export class WorkStart {
  readonly #deps: WorkStartDeps
  #serial: Promise<void> = Promise.resolve()

  constructor(deps: WorkStartDeps) {
    this.#deps = deps
  }

  async start(workId: string, deferPendingConfig = false): Promise<WorkView> {
    const run = this.#serial.then(() => this.#start(workId, deferPendingConfig))
    this.#serial = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async #start(workId: string, deferPendingConfig: boolean): Promise<WorkView> {
    await this.#deps.invalidateCredentials()
    const db = managementDb(this.#deps.env.MANAGEMENT_DB)
    const name = this.#deps.ctx.id.name
    if (name === undefined) throw new Error('Work objects are addressed by name')
    const agentId = workObjectAgentId(name)
    if (workObjectWorkId(name) !== workId) throw new Error('work_object_mismatch')
    let work = await getWork(db, workId)
    if (work === undefined) throw new TypeError(`Unknown work: ${workId}`)
    if (work.assigneeAgentId !== agentId) throw new Error('work_assignee_mismatch')
    if (work.status === 'completed') return work
    if (work.status === 'running' && work.submissionId !== undefined) return work
    const awaited = this.#deps.ctx.storage.kv.get<string>('work:lastRequestId')
    if (work.status === 'running' && awaited !== undefined && awaited !== `work-${workId}`) {
      return work
    }
    if (
      work.status === 'waiting_input' ||
      work.status === 'waiting_approval' ||
      work.status === 'paused' ||
      work.status === 'cancelled'
    ) {
      return work
    }
    if (work.status !== 'queued' && work.status !== 'running') throw new Error('work_not_startable')
    const source = await this.#deps.env.AGENTS.getByName(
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
      await this.#deps.link(failed)
      return failed
    }
    this.#deps.setWorkspaceId(work.workspaceId)
    this.#deps.ctx.storage.kv.put('work:workspaceId', work.workspaceId)
    const configured = await this.#deps.applyWorkConfig(work, deferPendingConfig)
    if (!configured.ok) {
      return (await getWork(db, workId)) ?? work
    }
    const started = await updateWorkStatusGuarded(db, workId, work.revision, 'running', Date.now())
    if (started) {
      const linked = await getWork(db, workId)
      if (linked !== undefined) await this.#deps.link(linked)
    }
    if (!started) {
      const current = await getWork(db, workId)
      if (current === undefined) throw new TypeError(`Unknown work: ${workId}`)
      if (current.status === 'running' && current.submissionId !== undefined) return current
      if (current.status === 'completed' || current.status === 'failed') return current
      if (current.status !== 'running') throw new Error('work_conflict')
      work = current
    }
    try {
      const content = await this.#deps.workPromptContent(work, false)
      this.#deps.nextCancelEpoch()
      this.#deps.ctx.storage.kv.put('work:lastRequestId', `work-${work.workId}`)
      const submission = await this.#deps.submitWorkInput(`work-${work.workId}`, content, {
        workId: work.workId,
        workspaceId: work.workspaceId,
        sourceMessageId: work.sourceMessageId,
        assigneeAgentId: work.assigneeAgentId,
      })
      this.#deps.ctx.storage.kv.put(`work:submitted:work-${work.workId}`, true)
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
        const failed = await getWork(db, workId)
        if (failed !== undefined) await this.#deps.link(failed).catch(() => undefined)
      }
      throw error
    }
    const final = await getWork(db, workId)
    if (final === undefined) throw new TypeError(`Unknown work: ${workId}`)
    await this.#deps.link(final)
    return await readWork(this.#deps.call(), work.workspaceId, workId)
  }
}
