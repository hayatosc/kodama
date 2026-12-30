import { SvelteMap } from 'svelte/reactivity'
import { formatToolActivity, type McpToolDisplayMap } from '#shared/lib/mcp.js'
import { preview } from '#shared/lib/preview.js'
import { resolveTarget } from './agent-reference.js'
import {
  activityOf,
  answeringRecipient,
  applyEvent,
  changesApprovals,
  emptyLive,
  failed,
  lookOf,
  transcriptView,
  type AgentLive,
} from './transcript.js'
import type { AgentPose, RunState } from '#entities/agent/index.js'
import type { QueuedMessage } from '#features/compose-message/index.js'
import type { SidebarAgent } from '#widgets/agent-sidebar/index.js'
import type { AgentEvent } from '@kodama/agents/protocol'

export const UNLABELED_QUEUE_TEXT = 'メッセージ（本文なし）'

const ADMISSION_GRACE_MS = 3_000

export type Flight = { id: number; from: string; to: string }

const TRANSIENT: ReadonlySet<RunState> = new Set(['running', 'queued', 'error'])

const RESTING: ReadonlySet<AgentPose> = new Set(['idle', 'live', 'sleep', 'worried', 'paused'])

function targetOf(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null || !('target' in args)) return undefined
  return typeof args.target === 'string' ? args.target : undefined
}

function lastReply(live: AgentLive): string | undefined {
  const { items } = transcriptView(live)
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]
    if (item?.kind === 'assistant') return preview(item.text)
  }
  return undefined
}

function observeDraft(live: AgentLive): AgentLive {
  let draft = $state.raw(live.draft)
  return {
    ...live,
    get draft() {
      return draft
    },
    set draft(next) {
      draft = next
    },
  }
}

export function createLiveWorkspace(
  registry: () => readonly SidebarAgent[],
  clock: () => number = Date.now,
  onapprovals: (agentId: string) => void = () => {},
  references: () => readonly Pick<SidebarAgent, 'agentId' | 'displayName'>[] = registry,
  onstalled?: () => void,
  mcpTools?: () => McpToolDisplayMap | undefined,
) {
  const lives = new SvelteMap<string, AgentLive>()
  const lastAt: Record<string, number> = $state({})
  const labels: Record<string, Record<number, string>> = $state({})
  const lastObserved = new Map<string, number>()
  const snapshots = new SvelteMap<string, number>()
  const settledRows = new WeakMap<
    AgentLive,
    { row: SidebarAgent; at: number | undefined; shown: SidebarAgent }
  >()
  const checks = new Set<ReturnType<typeof setTimeout>>()

  function clearChecks(): void {
    for (const check of checks) clearTimeout(check)
    checks.clear()
  }

  function checkAdmission(agentId: string, id: number): void {
    if (!onstalled || id <= (lastObserved.get(agentId) ?? -1)) return
    const snapshot = snapshots.get(agentId)
    const check = setTimeout(() => {
      checks.delete(check)
      if (snapshot !== snapshots.get(agentId) || id <= (lastObserved.get(agentId) ?? -1)) return
      clearChecks()
      onstalled?.()
    }, ADMISSION_GRACE_MS)
    checks.add(check)
  }

  function reconcileLabels(agentId: string, item: AgentEvent): void {
    const before = lastObserved.get(agentId) ?? -1
    const texts = labels[agentId]
    if (item.type === 'submission') {
      if (item.record.status === 'queued') return
      lastObserved.set(agentId, Math.max(before, item.record.id))
      if (texts) delete texts[item.record.id]
    } else if (item.type === 'snapshot' || item.type === 'inbox_update') {
      const snapshot = item.type === 'snapshot'
      const inbox = snapshot ? item.inbox : item.items
      const queued = new Set<number>(inbox.map(({ id }) => id))
      let seen = before
      for (const id of queued) seen = Math.max(seen, id)
      if (snapshot) {
        snapshots.set(agentId, (snapshots.get(agentId) ?? 0) + 1)
        for (const id of item.run?.inputs ?? []) seen = Math.max(seen, id)
      }
      lastObserved.set(agentId, seen)
      for (const id of Object.keys(texts ?? {}).map(Number))
        if (texts && !queued.has(id) && (snapshot || id <= seen)) delete texts[id]
    }
  }
  let flights: Flight[] = $state([])
  let now = $state(clock())
  let nextFlight = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function wake(): void {
    clearTimeout(timer)
    const ends = [...lives.values()].flatMap((live) =>
      live.flash && live.flash.until > now ? [live.flash.until] : [],
    )
    if (ends.length === 0) return
    timer = setTimeout(
      () => {
        now = clock()
        wake()
      },
      Math.min(...ends) - now,
    )
  }

  function recipient(target: string) {
    const match = resolveTarget(references(), target)
    return match && registry().find((row) => row.agentId === match.agentId)
  }

  function fly(agentId: string, item: AgentEvent): void {
    if (item.type === 'tool_execution_start' && item.toolName === 'contact_agent') {
      const target = recipient(targetOf(item.args) ?? '')
      if (target) flights.push({ id: nextFlight++, from: agentId, to: target.agentId })
    }
    if (item.type === 'tool_execution_end' && item.toolName === 'contact_agent' && item.entry) {
      const from = answeringRecipient(item.entry)
      if (from && registry().some((agent) => agent.agentId === from))
        flights.push({ id: nextFlight++, from, to: agentId })
    }
  }

  function decorate(row: SidebarAgent): SidebarAgent {
    const live = lives.get(row.agentId)
    if (!live || row.status === 'paused' || row.status === 'archived') return row
    const at = lastAt[row.agentId]
    const settled = settledRows.get(live)
    if (settled?.row === row && settled.at === at) return settled.shown
    const rest = RESTING.has(row.avatar.pose) ? row.avatar.pose : 'idle'
    const status = live.running
      ? 'running'
      : failed(live)
        ? 'error'
        : live.inbox.some(({ mode }) => mode !== 'write')
          ? 'queued'
          : TRANSIENT.has(row.status)
            ? 'live'
            : row.status
    const shown = {
      ...row,
      status,
      idle: live.loaded && !live.running && live.inbox.length === 0,
      avatar: {
        color: row.avatar.color,
        plumage: row.avatar.plumage,
        accessory: row.avatar.accessory,
        ...lookOf(live, now, rest),
      },
      latest:
        activityOf(
          live,
          (target) => recipient(target)?.displayName,
          (name) => formatToolActivity(name, mcpTools?.()),
        ) ??
        lastReply(live) ??
        row.latest,
      latestAt: at === undefined ? row.latestAt : new Date(at).toISOString(),
    }
    if (!live.running && !(live.flash && live.flash.until > now))
      settledRows.set(live, { row, at, shown })
    return shown
  }

  return {
    get agents(): SidebarAgent[] {
      return registry().map(decorate)
    },
    get flights(): readonly Flight[] {
      return flights
    },
    live(agentId: string): AgentLive {
      const existing = lives.get(agentId)
      if (existing) return existing
      const row = registry().find((candidate) => candidate.agentId === agentId)
      return row && row.kind !== 'working' ? { ...emptyLive(), loaded: true } : emptyLive()
    },
    snapshotCount(agentId: string): number {
      return snapshots.get(agentId) ?? 0
    },
    queue(agentId: string): QueuedMessage[] {
      return (lives.get(agentId)?.inbox ?? []).flatMap(({ id: submissionId, mode }) =>
        mode === 'write'
          ? []
          : [
              {
                submissionId,
                mode,
                text: labels[agentId]?.[submissionId] ?? UNLABELED_QUEUE_TEXT,
              },
            ],
      )
    },
    dispatch(agentId: string, item: AgentEvent): void {
      now = clock()
      fly(agentId, item)
      reconcileLabels(agentId, item)
      const current = lives.get(agentId)
      const next = applyEvent(current ?? emptyLive(), item, now)
      if (current && (item.type === 'message_start' || item.type === 'message_update')) {
        current.draft = next.draft
      } else {
        lives.set(agentId, observeDraft(next))
      }
      if (item.type === 'snapshot') {
        for (const entry of item.entries) {
          for (const message of entry.model ?? []) {
            if (message.timestamp > (lastAt[agentId] ?? 0)) lastAt[agentId] = message.timestamp
          }
        }
      } else if (item.type !== 'submission' || item.record.status !== 'unanswered')
        lastAt[agentId] = now
      wake()
      if (changesApprovals(item)) onapprovals(agentId)
    },
    labelOnAck(agentId: string, text: string): (submissionId: number) => void {
      const snapshot = snapshots.get(agentId)
      return (id) => {
        checkAdmission(agentId, id)
        const queued = lives
          .get(agentId)
          ?.inbox.some((item) => item.id === id && item.mode !== 'write')
        if (
          !queued &&
          (snapshot !== snapshots.get(agentId) || id <= (lastObserved.get(agentId) ?? -1))
        )
          return
        labels[agentId] ??= {}
        labels[agentId][id] = text
      }
    },
    land(id: number): void {
      flights = flights.filter((flight) => flight.id !== id)
    },
    dispose(): void {
      onstalled = undefined
      clearChecks()
      clearTimeout(timer)
    },
  }
}
