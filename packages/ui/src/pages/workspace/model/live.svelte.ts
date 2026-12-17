/**
 * The workspace's live state: each agent's events from `AgentService.subscribe`, folded with
 * {@link applyEvent}, and what the screen draws from them: the rows' poses, states, and lines,
 * the letters flying between agents, and the queue behind a run.
 *
 * @module
 */

import {
  activityOf,
  answeringRecipient,
  applyEvent,
  changesApprovals,
  emptyLive,
  failed,
  lookOf,
  type AgentLive,
  type TurnItem,
} from './transcript.js'
import type { AgentPose, RunState } from '#entities/agent/index.js'
import type { QueuedMessage } from '#features/compose-message/index.js'
import type { SidebarAgent } from '#widgets/agent-sidebar/index.js'
import type { AgentEvent } from '@kodama/agents/protocol'

/** Shown for a queued input this screen did not label, until its ack arrives. */
export const UNLABELED_QUEUE_TEXT = 'メッセージ（本文なし）'

// Admission is committed before the RPC returns. This is not a deadline for the model's reply.
const ADMISSION_GRACE_MS = 3_000

/** A letter flying from one agent's avatar to another's, for `contact_agent`. */
export type Flight = { id: number; from: string; to: string }

/** States the events decide once an agent has any; the rest come from the registry. */
const TRANSIENT: ReadonlySet<RunState> = new Set(['running', 'queued', 'error'])

/** Poses an agent rests in between runs; any other registry pose rests as `idle`. */
const RESTING: ReadonlySet<AgentPose> = new Set(['idle', 'live', 'sleep', 'worried', 'paused'])

/** The agent a `contact_agent` target names: a UUID, a slug, or a unique UUID prefix. */
export function resolveTarget<Row extends Pick<SidebarAgent, 'agentId' | 'slug'>>(
  agents: readonly Row[],
  target: string,
): Row | undefined {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  if (uuid.test(target)) return agents.find((agent) => agent.agentId === target)
  const prefix = target.length >= 4 && /^[0-9a-f-]+$/.test(target)
  const matches = agents.filter(
    (agent) => agent.slug === target || (prefix && agent.agentId.startsWith(target)),
  )
  return matches.length === 1 ? matches[0] : undefined
}

/** The target of a `contact_agent` call, from its arguments. */
function targetOf(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null || !('target' in args)) return undefined
  return typeof args.target === 'string' ? args.target : undefined
}

/** The first line of the last reply, for an idle agent's row. */
function lastReply(items: readonly TurnItem[]): string | undefined {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]
    if (item?.kind === 'assistant') return item.text.trim().split('\n')[0]
  }
  return undefined
}

/**
 * A live workspace over the registry rows `registry` returns. Rows without events stay as the
 * registry and notifications describe them.
 *
 * @param clock - The time events happen at; tests and stories pass their own.
 * @param onapprovals - Called with an agent whose pending approvals an event may have changed;
 *   they are read apart from the stream, so the screen reads them again.
 */
export function createLiveWorkspace(
  registry: () => readonly SidebarAgent[],
  clock: () => number = Date.now,
  onapprovals: (agentId: string) => void = () => {},
  references: () => readonly Pick<SidebarAgent, 'agentId' | 'slug'>[] = registry,
  onstalled?: () => void,
) {
  const lives: Record<string, AgentLive> = $state({})
  const lastAt: Record<string, number> = $state({})
  const labels: Record<string, Record<number, string>> = $state({})
  // Pi assigns submission IDs in admission order within one agent. A later ID in the
  // stream rules out retaining an earlier, absent ID, without keeping a tombstone per send.
  const lastObserved = new Map<string, number>()
  const snapshots = new Map<string, number>()
  const checks = new Set<ReturnType<typeof setTimeout>>()

  function clearChecks(): void {
    for (const check of checks) clearTimeout(check)
    checks.clear()
  }

  // A deployment can leave the old stream open and heartbeating without new agent events.
  function checkAdmission(agentId: string, id: number): void {
    if (!onstalled || id <= (lastObserved.get(agentId) ?? -1)) return
    const snapshot = snapshots.get(agentId)
    const check = setTimeout(() => {
      checks.delete(check)
      if (snapshot !== snapshots.get(agentId) || id <= (lastObserved.get(agentId) ?? -1)) return
      // All agents share a stream; one replacement snapshot per agent covers every pending ack.
      clearChecks()
      onstalled?.()
    }, ADMISSION_GRACE_MS)
    checks.add(check)
  }

  function reconcileLabels(agentId: string, item: AgentEvent): void {
    const before = lastObserved.get(agentId) ?? -1
    const texts = labels[agentId]
    if (item.type === 'submission') {
      if (item.record.status === 'queued') return // Its inbox_update follows.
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

  /** Wakes once the earliest passing pose ends, so the avatar returns to rest on its own. */
  function wake(): void {
    clearTimeout(timer)
    const ends = Object.values(lives).flatMap((live) =>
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

  // Even a hidden registry row can make a UUID prefix ambiguous.
  function recipient(target: string) {
    const match = resolveTarget(references(), target)
    return match && registry().find((row) => row.agentId === match.agentId)
  }

  /** Sends a letter for a contact: out when the call starts, back when it returns. */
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

  /** The registry row with what the agent's events say about it now. */
  function decorate(row: SidebarAgent): SidebarAgent {
    const live = lives[row.agentId]
    if (!live || row.status === 'paused' || row.status === 'archived') return row
    const rest = RESTING.has(row.avatar.pose) ? row.avatar.pose : 'idle'
    // Running, failed, and queued are what the events say now; the registry's word for them is
    // older, so once an agent has events it settles on `live` unless one of them still holds.
    const status = live.running
      ? 'running'
      : failed(live)
        ? 'error'
        : live.inbox.some(({ mode }) => mode !== 'write')
          ? 'queued'
          : TRANSIENT.has(row.status)
            ? 'live'
            : row.status
    const at = lastAt[row.agentId]
    return {
      ...row,
      status,
      avatar: { color: row.avatar.color, ...lookOf(live, now, rest) },
      latest:
        activityOf(live, (target) => recipient(target)?.displayName ?? target) ??
        lastReply(live.items) ??
        row.latest,
      latestAt: at === undefined ? row.latestAt : new Date(at).toISOString(),
    }
  }

  return {
    /** The registry rows as the screen shows them now. */
    get agents(): SidebarAgent[] {
      return registry().map(decorate)
    },
    /** Letters in the air; the screen calls {@link land} when one arrives. */
    get flights(): readonly Flight[] {
      return flights
    },
    /** One agent's conversation and run. */
    live(agentId: string): AgentLive {
      const existing = lives[agentId]
      if (existing) return existing
      const row = registry().find((candidate) => candidate.agentId === agentId)
      // Dedicated agents are never subscribed (the events route serves working agents
      // only), so no snapshot will ever arrive: their conversation is settled-empty,
      // not perpetually loading.
      return row && row.kind !== 'working' ? { ...emptyLive(), loaded: true } : emptyLive()
    },
    /**
     * The admitted inputs and their boundary modes. The inbox omits message text, so only
     * messages this screen sent have text to show.
     */
    queue(agentId: string): QueuedMessage[] {
      return (lives[agentId]?.inbox ?? []).flatMap(({ id: submissionId, mode }) =>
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
    /** One event from an agent's stream. */
    dispatch(agentId: string, item: AgentEvent): void {
      now = clock()
      fly(agentId, item)
      reconcileLabels(agentId, item)
      lives[agentId] = applyEvent(lives[agentId] ?? emptyLive(), item, now)
      if (item.type === 'snapshot') {
        for (const entry of item.entries) {
          for (const message of entry.model ?? []) {
            if (message.timestamp > (lastAt[agentId] ?? 0)) lastAt[agentId] = message.timestamp
          }
        }
      } else lastAt[agentId] = now
      wake()
      if (changesApprovals(item)) onapprovals(agentId)
    },
    /** Bind one actual dispatch to its eventual ack, never by matching text or send order. */
    labelOnAck(agentId: string, text: string): (submissionId: number) => void {
      const snapshot = snapshots.get(agentId)
      return (id) => {
        checkAdmission(agentId, id)
        const queued = lives[agentId]?.inbox.some((item) => item.id === id && item.mode !== 'write')
        // An ack can beat its stream event. After a replacement snapshot, though, the
        // stream may already have skipped removal/settlement: only an exact queued ID is safe.
        if (
          !queued &&
          (snapshot !== snapshots.get(agentId) || id <= (lastObserved.get(agentId) ?? -1))
        )
          return
        labels[agentId] ??= {}
        labels[agentId][id] = text
      }
    },
    /** A letter arrived. */
    land(id: number): void {
      flights = flights.filter((flight) => flight.id !== id)
    },
    /** Stop timers and ignore acknowledgements arriving after the screen goes away. */
    dispose(): void {
      onstalled = undefined
      clearChecks()
      clearTimeout(timer)
    },
  }
}
