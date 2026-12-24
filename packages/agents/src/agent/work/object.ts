import { Agent } from '../agent.ts'
import { managementDb } from '../../control-plane/db.ts'
import { findAgentById } from '../../control-plane/registry.repository.ts'
import { findWorkspaceById } from '../../control-plane/workspace.repository.ts'
import { getWork, updateWorkStatus } from '../../control-plane/work.repository.ts'
import type { WorkView } from '../../protocol.ts'
import { workObjectAgentId, workObjectWorkId } from '../../lib/work-object-name.ts'

export class WorkObject extends Agent {
  #db() {
    return managementDb(this.env.MANAGEMENT_DB)
  }

  async readWork(workId: string): Promise<WorkView> {
    const row = await getWork(this.#db(), workId)
    if (row === undefined) throw new TypeError(`Unknown work: ${workId}`)
    return row
  }

  async startWork(workId: string): Promise<WorkView> {
    const db = this.#db()
    const name = this.ctx.id.name
    if (name === undefined) throw new Error('Work objects are addressed by name')
    const agentId = workObjectAgentId(name)
    if (workObjectWorkId(name) !== workId) throw new Error('work_object_mismatch')
    let work = await getWork(db, workId)
    if (work === undefined) throw new TypeError(`Unknown work: ${workId}`)
    if (work.assigneeAgentId !== agentId) throw new Error('work_assignee_mismatch')
    if (work.status === 'running' || work.status === 'completed') return work
    if (work.status !== 'queued') throw new Error('work_not_startable')
    const workspace = await findWorkspaceById(db, work.workspaceId)
    const assignee = await findAgentById(db, work.assigneeAgentId)
    if (
      workspace === undefined ||
      workspace.status !== 'active' ||
      !workspace.memberIds.includes(work.assigneeAgentId) ||
      assignee === undefined ||
      assignee.kind !== 'working' ||
      assignee.status !== 'active'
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
      work = await getWork(db, workId)
      if (work === undefined) throw new TypeError(`Unknown work: ${workId}`)
      return work
    }
    if (!(await updateWorkStatus(db, workId, work.revision, 'running', Date.now()))) {
      throw new Error('work_conflict')
    }
    try {
      const submission = await this.submitOperatorInput(
        `work-${work.workId}`,
        `Work: ${work.title}\nWorkspace: ${work.workspaceId}\nContext: ${work.context}\nInputs: ${work.inputIds.join(', ')}`,
        {
          workId: work.workId,
          workspaceId: work.workspaceId,
          sourceMessageId: work.sourceMessageId,
          assigneeAgentId: work.assigneeAgentId,
        },
      )
      const current = await getWork(db, workId)
      if (current === undefined) throw new TypeError(`Unknown work: ${workId}`)
      await updateWorkStatus(db, workId, current.revision, 'running', Date.now(), submission.id)
    } catch (error) {
      const current = await getWork(db, workId)
      if (current !== undefined) {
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
    return this.readWork(workId)
  }
}
