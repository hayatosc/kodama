import { DurableObject } from 'cloudflare:workers'
import type { AgentEnv } from '../../env.ts'
import { encodeWorkspaceEvent } from '../../events.ts'
import type { WorkspaceStreamEvent, WorkspaceSummary } from '../../protocol.ts'
import { managementDb } from '../../control-plane/db.ts'
import { listRegistryAgents } from '../../control-plane/registry.repository.ts'
import {
  findWorkspaceById,
  listWorkspaceDirectory,
} from '../../control-plane/workspace.repository.ts'
import type { WorkspaceDirectoryRow } from '../../control-plane/workspace.repository.ts'
import type { AgentRow } from '../../control-plane/db.ts'
import { workspaceMemberViews } from './views.ts'

export async function resumeMemberWorkspaceExtraction(
  env: Pick<AgentEnv, 'MANAGEMENT_DB' | 'AGENTS'>,
  agentId: string,
): Promise<void> {
  const rooms = await listWorkspaceDirectory(managementDb(env.MANAGEMENT_DB), {
    memberAgentId: agentId,
    status: 'active',
  })
  await Promise.all(
    rooms
      .filter((room) => room.status === 'active')
      .map((room) => env.AGENTS.getByName(room.objectName).resumeWorkspaceExtraction(agentId)),
  )
}

const encoder = new TextEncoder()

interface Subscriber {
  push(event: WorkspaceStreamEvent, frame: Uint8Array): void
}

function summaryOf(
  row: WorkspaceDirectoryRow,
  agents: ReadonlyMap<string, AgentRow>,
): WorkspaceSummary {
  if (row.status === 'creating') throw new Error(`workspace_not_initialized: ${row.workspaceId}`)
  return {
    workspaceId: row.workspaceId,
    name: row.name,
    status: row.status,
    members: workspaceMemberViews(row.memberIds, agents, row.participations),
    revision: row.projectionRevision,
    lastMessageSeq: row.lastMessageSeq,
    unreadCount: Math.max(0, row.lastMessageSeq - row.readPosition),
    working: row.activeTurnCount > 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export class WorkspaceDirectoryObject extends DurableObject<AgentEnv> {
  readonly #subscribers = new Set<Subscriber>()
  readonly #revisions = new Map<string, number>()

  #publish(event: WorkspaceStreamEvent): void {
    const frame = encoder.encode(encodeWorkspaceEvent(event))
    for (const subscriber of this.#subscribers) {
      try {
        subscriber.push(event, frame)
      } catch {
        this.#subscribers.delete(subscriber)
      }
    }
  }

  publishWorkspaceWork(event: WorkspaceStreamEvent & { type: 'work' }): void {
    this.#publish(event)
  }

  async publishWorkspaceSummary(summary: WorkspaceSummary): Promise<void> {
    const previous = this.#revisions.get(summary.workspaceId)
    if (previous !== undefined && summary.revision <= previous) return
    const row = await findWorkspaceById(managementDb(this.env.MANAGEMENT_DB), summary.workspaceId)
    if (row !== undefined && summary.revision < row.projectionRevision) return
    const latest = this.#revisions.get(summary.workspaceId)
    if (latest !== undefined && summary.revision <= latest) return
    this.#revisions.set(summary.workspaceId, summary.revision)
    this.#publish({ type: 'summary', workspaceId: summary.workspaceId, workspace: summary })
  }

  async subscribeWorkspaceDirectory(): Promise<ReadableStream<Uint8Array>> {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    let ready = false
    const buffered: { event: WorkspaceStreamEvent; frame: Uint8Array }[] = []
    const subscriber: Subscriber = {
      push: (event, frame) => {
        if (ready) controller?.enqueue(frame)
        else buffered.push({ event, frame })
      },
    }
    this.#subscribers.add(subscriber)
    try {
      const db = managementDb(this.env.MANAGEMENT_DB)
      const rows = (await listWorkspaceDirectory(db, {})).filter((row) => row.status !== 'creating')
      const agents = new Map((await listRegistryAgents(db, {})).map((row) => [row.agentId, row]))
      const workspaces = rows.map((row) => summaryOf(row, agents))
      const listFrame = encoder.encode(encodeWorkspaceEvent({ type: 'list', workspaces }))
      return new ReadableStream<Uint8Array>({
        start: (streamController) => {
          controller = streamController
          ready = true
          controller.enqueue(listFrame)
          const listed = new Map(
            workspaces.map((workspace) => [workspace.workspaceId, workspace.revision]),
          )
          for (const item of buffered) {
            if (
              item.event.type === 'summary' &&
              item.event.workspace.revision <= (listed.get(item.event.workspaceId) ?? -1)
            ) {
              continue
            }
            controller.enqueue(item.frame)
          }
          buffered.length = 0
        },
        cancel: () => {
          this.#subscribers.delete(subscriber)
        },
      })
    } catch (error) {
      this.#subscribers.delete(subscriber)
      throw error
    }
  }
}
