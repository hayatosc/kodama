import type { WorkspaceStreamEvent } from '../../protocol.ts'
import type { AgentEnv } from '../../env.ts'
import { managementDb } from '../registry/db.ts'
import { findAgentById } from '../registry/registry-db.ts'
import { listWorkLinksByWorkspace } from '../registry/work-db.ts'
import type { LocalDb } from '../object-storage/db.ts'
import {
  listWorkspaceWorkLinks,
  publishWorkspaceReport,
  upsertWorkspaceWorkLink,
  workspaceMessageById,
  workspaceSnapshot,
  workspaceState,
  workspaceWorkReportReceipt,
} from './storage/workspace.ts'
import { workspaceMessageViewOf } from './views.ts'
import type {
  WorkspaceState,
  WorkspaceWorkLink,
  WorkspaceWorkReportInput,
  WorkspaceWorkReportResult,
  WorkspaceWorkSource,
} from './types.ts'

const WORK_LINKS_BACKFILLED_KEY = 'workspace:workLinksBackfilled'

interface WorkspaceWorkLinksDeps {
  ctx: DurableObjectState
  env: AgentEnv
  local: Promise<LocalDb>
  publish: (event: WorkspaceStreamEvent) => void
  project: (state: WorkspaceState) => Promise<void>
}

export function createWorkspaceWorkLinks(deps: WorkspaceWorkLinksDeps) {
  async function reportReceipt(input: { workId: string; receipt: string; payloadHash: string }) {
    return workspaceWorkReportReceipt(await deps.local, input)
  }

  async function publishReport(
    input: WorkspaceWorkReportInput,
  ): Promise<WorkspaceWorkReportResult> {
    const db = await deps.local
    const agent = await findAgentById(managementDb(deps.env.MANAGEMENT_DB), input.authorAgentId)
    const existing = workspaceWorkReportReceipt(db, input)
    if (existing !== undefined) return { created: false, message: existing }
    if (agent?.kind !== 'working' || agent.status !== 'active') {
      throw new Error('work_report_unauthorized:owner_unavailable')
    }
    if (agent.currentVersion !== agent.appliedVersion) throw new Error('work_report_config_pending')
    const result = publishWorkspaceReport(db, { ...input, authorDisplayName: agent.displayName })
    if (!result.created) return result
    deps.publish({
      type: 'message',
      workspaceId: input.workspaceId,
      message: workspaceMessageViewOf(result.message),
    })
    await deps.project(workspaceSnapshot(db))
    return result
  }

  async function link(link: WorkspaceWorkLink): Promise<void> {
    const db = await deps.local
    const state = workspaceState(db)
    if (state === undefined || link.workspaceId !== state.workspaceId) {
      throw new Error('workspace_work_link_mismatch')
    }
    if (!upsertWorkspaceWorkLink(db, link)) return
    const next = workspaceState(db)
    if (
      next === undefined ||
      next.status !== 'active' ||
      !next.memberIds.includes(link.assigneeAgentId) ||
      (next.memberGenerations[link.assigneeAgentId] ?? 1) !== link.memberGeneration
    ) {
      return
    }
    deps.publish({
      type: 'work',
      workspaceId: next.workspaceId,
      workId: link.workId,
      revision: link.revision,
    })
  }

  async function invalidate(workId: string): Promise<void> {
    const db = await deps.local
    const state = workspaceState(db)
    if (state === undefined || state.status !== 'active') return
    const link = listWorkspaceWorkLinks(db, state.workspaceId).find(
      (item) => item.workId === workId,
    )
    if (
      link === undefined ||
      !state.memberIds.includes(link.assigneeAgentId) ||
      (state.memberGenerations[link.assigneeAgentId] ?? 1) !== link.memberGeneration
    ) {
      return
    }
    deps.publish({
      type: 'work',
      workspaceId: state.workspaceId,
      workId,
      revision: link.revision,
    })
  }

  // Work created before the link table existed is only in D1, so copy it once per room.
  async function backfill(db: LocalDb, workspaceId: string): Promise<void> {
    if (deps.ctx.storage.kv.get<boolean>(WORK_LINKS_BACKFILLED_KEY) === true) return
    const works = await listWorkLinksByWorkspace(managementDb(deps.env.MANAGEMENT_DB), workspaceId)
    for (const work of works) upsertWorkspaceWorkLink(db, work)
    deps.ctx.storage.kv.put(WORK_LINKS_BACKFILLED_KEY, true)
  }

  async function list(): Promise<WorkspaceWorkLink[]> {
    const db = await deps.local
    const room = workspaceState(db)
    if (room === undefined || room.status !== 'active') return []
    await backfill(db, room.workspaceId)
    const state = workspaceState(db)
    if (state === undefined || state.status !== 'active') return []
    return listWorkspaceWorkLinks(db, state.workspaceId).filter(
      (link) =>
        state.memberIds.includes(link.assigneeAgentId) &&
        (state.memberGenerations[link.assigneeAgentId] ?? 1) === link.memberGeneration,
    )
  }

  async function source(request: { messageId: string }): Promise<WorkspaceWorkSource | undefined> {
    const db = await deps.local
    const state = workspaceState(db)
    if (state === undefined) return undefined
    const message = workspaceMessageById(db, request.messageId)
    if (message === undefined) return undefined
    return {
      workspaceId: state.workspaceId,
      status: state.status,
      revision: state.revision,
      membershipGeneration: state.membershipGeneration,
      memberIds: state.memberIds,
      memberGenerations: state.memberGenerations,
      message: {
        messageId: message.messageId,
        content: message.content,
        actorKind: message.actorKind,
        actorAgentId: message.actorAgentId,
        createdAt: message.createdAt,
      },
    }
  }

  return { reportReceipt, publishReport, link, invalidate, list, source }
}
