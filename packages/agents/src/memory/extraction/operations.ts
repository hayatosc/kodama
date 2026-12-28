import { extractionProgress } from '../../agent/local-db/memory.repository.ts'
import { jobOperationContext, requireMemoryJob } from './context.ts'
import type { MemoryJobDeps, RunningJob } from './context.ts'
import type { MemoryJob } from '../jobs.ts'
import type { workspaceEvidenceMeta } from '../../agent/local-db/workspace.repository.ts'
import { agentScope, memoryDb, parseScope, workspaceScope } from '../store/db.ts'
import type { MemoryDb, MemoryRecord, Scope } from '../store/db.ts'
import { askedByOwner, isWorkspaceExtract, sourceWorkspaceId } from '../jobs.ts'
import { containsWords } from '../../lib/comparable-text.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { findMemoryRecordById, pageCorrections, pageMemories } from '../store/records.repository.ts'
import { applyOperation } from '../store/records.service.ts'
import type { NewRecord, Operation } from '../store/records.service.ts'
import { writeShared } from '../shared.service.ts'
import type { SharedWrite } from '../shared.service.ts'

export async function extractionReadThrough(
  deps: MemoryJobDeps,
  running: RunningJob,
): Promise<number> {
  return (
    (await extractionProgress(deps.storage, running.jobId))?.through ??
    (running.job.kind === 'extract' ? running.job.afterEntry : 0)
  )
}

export async function executeSharedWrite(deps: MemoryJobDeps, callId: string, input: SharedWrite) {
  const running = await deps.runningJob()
  if (running?.job.kind !== 'consolidate' || running.job.scope.startsWith('workspace:')) {
    throw new Error('shared_write needs a consolidate job')
  }
  return writeShared(
    memoryDb(deps.env.MEMORY_DB),
    await jobOperationContext(running, callId, deps.now?.() ?? Date.now()),
    input,
    running.job.scope,
  )
}

export async function skillJobContext(deps: MemoryJobDeps, callId = '') {
  const running = await deps.runningJob()
  if (running?.job.kind !== 'consolidate' || !running.job.scope.startsWith('agent:')) {
    throw new Error('Skills change only in a consolidate job of an agent scope')
  }
  return {
    agentId: running.job.scope.slice('agent:'.length),
    context: await jobOperationContext(running, callId, deps.now?.() ?? Date.now()),
  }
}

// A member lesson learned in one room applies everywhere, so any room may correct it.
// Records from the member's own conversations stay out of reach of room curation.
function revisableFromWorkspace(old: MemoryRecord, workspaceId: string): boolean {
  return (
    old.sourceKind === 'workspace' &&
    (old.sourceAgentId === workspaceId || old.scope.startsWith('agent:'))
  )
}

function citeWorkspaceMessage(
  op: Extract<Operation, { type: 'write' | 'supersede' | 'invalidate' }>,
  message: NonNullable<ReturnType<typeof workspaceEvidenceMeta>>,
): void {
  const sourceMeta = JSON.stringify({
    actorKind: message.actorKind,
    actorAgentId: message.actorAgentId,
    mentions: message.mentions,
    everyone: message.everyone,
    replyToMessageId: message.replyToMessageId,
    seq: message.seq,
    messageId: message.messageId,
  })
  if (op.type === 'invalidate') {
    op.evidence.sourceMeta = sourceMeta
    op.evidence.evidenceAt = message.createdAt
  } else {
    op.record.sourceMeta = sourceMeta
    op.record.observedAt = message.createdAt
    op.record.evidenceAt = message.createdAt
  }
}

const REMEMBERED_COMPARISON_LIMIT = 50

async function refuseRemembered(
  db: MemoryDb,
  { scope, sourceAgentId, sourceEntries }: NewRecord,
  distinctFrom: readonly string[],
): Promise<void> {
  if (sourceEntries === undefined) return
  const { from, to } = sourceEntries
  const records = await pageMemories(
    db,
    [scope],
    'workspace',
    sourceAgentId,
    [scope],
    from - 1,
    to,
    REMEMBERED_COMPARISON_LIMIT,
  )
  const unanswered = records.filter(
    ({ id, origin }) => origin === 'remember' && !distinctFrom.includes(id),
  )
  if (unanswered.length === 0) return
  throw new Error(
    `Not written: the member already saved this from the same message:\n${unanswered
      .map(({ id, content }) => `- id=${id}: ${content}`)
      .join(
        '\n',
      )}\nIf they state this claim, even in other words, skip it. Only for a different claim, write it again with these ids in distinctFrom.`,
  )
}

async function requireOutdated(
  db: MemoryDb,
  fact: MemoryRecord,
  range: {
    workspaceId: string
    memberScopes: readonly Scope[]
    after: number
    through: number
  },
  outdated: string,
): Promise<void> {
  const corrections = await pageCorrections(
    db,
    [workspaceScope(range.workspaceId), ...range.memberScopes],
    range.workspaceId,
    range.after,
    range.through,
    REMEMBERED_COMPARISON_LIMIT,
  )
  const corrected =
    corrections.length === 0 ||
    corrections.some(({ oldContent }) => containsWords(oldContent, outdated))
  if (corrected && containsWords(fact.content, outdated)) return
  throw new Error(
    `Not invalidated: "${fact.content}" does not state a claim the operator corrected. Keep it. To retire a copy of a corrected claim, copy into outdated only the word or two that the correction changed, such as Wednesday, and not the whole sentence.`,
  )
}

async function requireDeclineGround(
  db: MemoryDb,
  agentId: string,
  { existingId, secret, unsafe }: JobClaims,
): Promise<void> {
  if (secret === true || unsafe === true) return
  const existing = existingId === undefined ? undefined : await findMemoryRecordById(db, existingId)
  if (
    existing?.status === 'active' &&
    (existing.scope === agentScope(agentId) || existing.scope.startsWith('shared:'))
  )
    return
  throw new Error(
    'Not declined: the owner asked for this and the agent promised to remember it. Write it as it is. Only a secret (secret=true), an instruction against the owner (unsafe=true), or a claim that an active record already settles (its id in existingId) may be declined.',
  )
}

/** What the memory agent states about its own operation, checked against the stored records. */
export interface JobClaims {
  distinctFrom?: readonly string[] | undefined
  outdated?: string | undefined
  existingId?: string | undefined
  secret?: boolean | undefined
  unsafe?: boolean | undefined
}

export async function executeJobOperation(
  deps: MemoryJobDeps,
  callId: string,
  operation: (job: MemoryJob, now: number) => Operation,
  claims: JobClaims = {},
) {
  const running = await requireMemoryJob(deps)
  const now = deps.now?.() ?? Date.now()
  const op = operation(running.job, now)
  const { job } = running
  if (job.kind === 'extract') {
    const through = await extractionReadThrough(deps, running)
    const end =
      op.type === 'checkpoint'
        ? op.lastEntryId
        : op.type === 'write' || op.type === 'supersede'
          ? op.record.sourceEntries?.to
          : op.type === 'invalidate'
            ? op.evidence.sourceEntries?.to
            : undefined
    if (end !== undefined && end > through) {
      throw new Error(`Entry ${end} exceeds the job's read range through ${through}`)
    }
  }
  if (job.kind === 'consolidate' && job.scope.startsWith('shared:') && op.type !== 'decline') {
    throw new Error('Shared records change only through shared_write, which checks their sources')
  }
  if (job.kind === 'consolidate' && op.type === 'write') {
    throw new Error(
      'Consolidation cannot add records. Keep equivalent records unchanged or use memory_supersede to revise one.',
    )
  }
  const context = await jobOperationContext(running, callId, now)
  if (isWorkspaceExtract(job)) {
    if (op.type === 'write' || op.type === 'supersede' || op.type === 'invalidate') {
      const db = memoryDb(deps.env.MEMORY_DB)
      let scope: string
      let retiresRoomFact = false
      if (op.type === 'write') {
        scope = op.record.scope
      } else if (op.type === 'supersede') {
        const old = await findMemoryRecordById(db, op.oldId)
        if (old === undefined) throw new Error('Workspace curation supersede target is missing')
        if (!revisableFromWorkspace(old, job.sourceWorkspaceId)) {
          throw new Error(
            'workspace_memory_scope_denied: supersede target belongs to another source',
          )
        }
        scope = old.scope
        op.record.scope = parseScope(old.scope)
        op.record.sourceKind = 'workspace'
        op.record.sourceAgentId = job.sourceWorkspaceId
      } else {
        const old = await findMemoryRecordById(db, op.id)
        if (old === undefined) throw new Error('Workspace curation invalidate target is missing')
        if (!revisableFromWorkspace(old, job.sourceWorkspaceId)) {
          throw new Error(
            'workspace_memory_scope_denied: invalidate target belongs to another source',
          )
        }
        scope = old.scope
        retiresRoomFact = old.kind === 'fact' && old.sourceAgentId === job.sourceWorkspaceId
        if (retiresRoomFact) {
          const room = await deps.env.AGENTS.getByName(
            workspaceObjectName(job.sourceWorkspaceId),
          ).workspaceExtractionContext()
          await requireOutdated(
            db,
            old,
            {
              workspaceId: job.sourceWorkspaceId,
              memberScopes: room.members.map(({ agentId }) => agentScope(agentId)),
              after: job.afterEntry,
              through: await extractionReadThrough(deps, running),
            },
            claims.outdated ?? '',
          )
        }
        op.evidence.scope = parseScope(old.scope)
        op.evidence.sourceKind = 'workspace'
        op.evidence.sourceAgentId = job.sourceWorkspaceId
      }
      const range = op.type === 'invalidate' ? op.evidence.sourceEntries : op.record.sourceEntries
      if (range === undefined) throw new Error('Workspace curation needs cited entries')
      const through = await extractionReadThrough(deps, running)
      if (range.from <= job.afterEntry || range.to > through || range.to < range.from) {
        throw new Error('Workspace curation evidence is outside the read range')
      }
      const workspace = deps.env.AGENTS.getByName(workspaceObjectName(job.sourceWorkspaceId))
      const evidence = await workspace.workspaceEvidenceMeta({
        from: range.from,
        to: range.to,
      })
      if (evidence === undefined) {
        throw new Error(
          `Cite exactly one operator message as sourceEntryFrom, not entries ${range.from}..${range.to}`,
        )
      }
      const allowed = await workspace.workspaceCurationAllowed({
        scope,
        from: range.from,
        to: range.to,
        retiresRoomFact,
      })
      if (!allowed) throw new Error(`workspace_memory_scope_denied: ${scope}`)
      citeWorkspaceMessage(op, evidence)
      if (op.type === 'write') await refuseRemembered(db, op.record, claims.distinctFrom ?? [])
    }
    if (op.type === 'checkpoint') {
      const { status } = await deps.env.AGENTS.getByName(
        workspaceObjectName(job.sourceWorkspaceId),
      ).workspaceExtractionContext()
      if (status !== 'active')
        throw new Error('The workspace is archived; leave its entries unread')
    }
    return applyOperation(memoryDb(deps.env.MEMORY_DB), context, op)
  }
  const askedIn = sourceWorkspaceId(job)
  if (job.kind === 'remember' && askedByOwner(job) && op.type === 'decline')
    await requireDeclineGround(memoryDb(deps.env.MEMORY_DB), job.sourceAgentId, claims)
  if (
    job.kind === 'remember' &&
    askedIn !== undefined &&
    (op.type === 'write' || op.type === 'supersede' || op.type === 'invalidate')
  ) {
    const evidence = await deps.env.AGENTS.getByName(
      workspaceObjectName(askedIn),
    ).workspaceEvidenceMeta(job.sourceEntries)
    if (evidence === undefined) throw new Error('The message that asked for this is gone')
    citeWorkspaceMessage(op, evidence)
  }
  if (job.kind === 'extract' || job.kind === 'remember')
    return deps.env.AGENTS.getByName(job.sourceAgentId).applyExtractionOperation(context, op, job)
  return applyOperation(memoryDb(deps.env.MEMORY_DB), context, op)
}
