import type { DraftFile } from '#features/compose-message/index.js'
import type { AgentLive } from './transcript.js'
import type { HandoffRewrite } from '@kodama/agents/protocol'

export type OptimisticSend = {
  handoffRewrite?: HandoffRewrite
  attachments?: DraftFile[]
  requestId: string
  agentId: string
  text: string
  whenBusy: 'steer' | 'followUp'
  phase: 'sending' | 'failed'
  seenKeys: readonly string[]
  /** The newest entry held when the message was sent. */
  newestId?: number
  submissionId?: number
  seenQueued?: boolean
  session?: boolean
}

export function userItemKeys(items: readonly { kind: string; key: string }[]): string[] {
  return items.flatMap((item) => (item.kind === 'user' ? [item.key] : []))
}

export type UserItem = {
  kind: string
  key: string
  entryId?: number
  text?: string
  requestId?: string
}

function matchSends(items: readonly UserItem[], echoes: readonly OptimisticSend[]) {
  const requests = new Set<string>()
  const users = items.filter((item) => item.kind === 'user')
  for (const item of users) if (item.requestId) requests.add(item.requestId)
  const landed = new Set<string>()
  const used = new Map<string, string[]>()
  for (const echo of echoes) {
    if (requests.has(echo.requestId)) {
      landed.add(echo.requestId)
      continue
    }
    if (echo.attachments?.length) continue
    const keys = used.get(echo.text) ?? []
    const seen = users.findLast((item) => echo.seenKeys.includes(item.key))
    const newest = echo.newestId ?? seen?.entryId ?? -1
    const match = users.find(
      (item) =>
        !item.requestId &&
        item.text === echo.text &&
        (item.entryId ?? Infinity) > newest &&
        !echo.seenKeys.includes(item.key) &&
        !keys.includes(item.key),
    )
    if (!match) continue
    keys.push(match.key)
    used.set(echo.text, keys)
    landed.add(echo.requestId)
  }
  return { landed, used }
}

export function landedRequestIds(
  items: readonly UserItem[],
  echoes: readonly OptimisticSend[],
): Set<string> {
  return matchSends(items, echoes).landed
}

export function pendingEchoes<T extends OptimisticSend>(
  items: readonly UserItem[],
  echoes: readonly T[],
): T[] {
  const landed = landedRequestIds(items, echoes)
  return echoes.filter((echo) => echo.whenBusy === 'steer' && !landed.has(echo.requestId))
}

export function pendingFollowUps<T extends OptimisticSend>(
  queue: readonly { submissionId: number }[],
  echoes: readonly T[],
  items: readonly UserItem[] = [],
): T[] {
  const ids = new Set(queue.map((item) => item.submissionId))
  const landed = landedRequestIds(items, echoes)
  return echoes.filter(
    (echo) =>
      echo.whenBusy === 'followUp' &&
      echo.phase === 'sending' &&
      !echo.seenQueued &&
      !landed.has(echo.requestId) &&
      (echo.submissionId === undefined || !ids.has(echo.submissionId)),
  )
}

export function assistantReplyKeys(items: readonly { kind: string; key: string }[]): string {
  let mark = ''
  for (const item of items) if (item.kind === 'assistant') mark += `${item.key}\n`
  return mark
}

export function replyAnnouncement(text: string): string {
  const line =
    text
      .trim()
      .split('\n')
      .find((row) => row.trim()) ?? ''
  return line ? `応答が届きました。${Array.from(line).slice(0, 80).join('')}` : '応答が届きました'
}

export function settleSends(
  sends: readonly OptimisticSend[],
  agentId: string | undefined,
  items: readonly UserItem[],
  queue: readonly { submissionId: number }[],
): OptimisticSend[] {
  if (!agentId) return [...sends]
  const queued = new Set(queue.map((item) => item.submissionId))
  const { landed, used } = matchSends(
    items,
    sends.filter((send) => send.agentId === agentId),
  )
  return sends.flatMap((send) => {
    if (send.agentId !== agentId) return [send]
    if (landed.has(send.requestId)) return []
    const keys = used.get(send.text)?.filter((key) => !send.seenKeys.includes(key))
    if (keys?.length) send = { ...send, seenKeys: [...send.seenKeys, ...keys] }
    if (send.phase === 'failed') return [send]
    if (send.seenQueued || send.submissionId === undefined || !queued.has(send.submissionId))
      return [send]
    return [{ ...send, seenQueued: true }]
  })
}

export function unplacedSends(
  sends: readonly OptimisticSend[],
  agentId: string,
  live: Pick<AgentLive, 'loaded' | 'running' | 'inbox'>,
): OptimisticSend[] {
  if (!live.loaded || live.running) return []
  const queued = new Set<number>(live.inbox.map((item) => item.id))
  return sends.filter(
    (send) =>
      send.agentId === agentId &&
      send.phase === 'sending' &&
      send.submissionId !== undefined &&
      !queued.has(send.submissionId),
  )
}

export function reconcileRestored(
  sends: readonly OptimisticSend[],
  agentId: string | undefined,
  items: readonly UserItem[],
  queue: readonly { submissionId: number }[],
): OptimisticSend[] {
  const settled = settleSends(sends, agentId, items, queue)
  if (!agentId) return settled
  const queued = new Set(queue.map((item) => item.submissionId))
  return settled.map((send) => {
    if (send.agentId !== agentId || send.phase !== 'sending' || send.session) return send
    const inQueue = send.submissionId !== undefined && queued.has(send.submissionId)
    if (inQueue) return send.seenQueued ? send : { ...send, seenQueued: true }
    return { ...send, phase: 'failed' }
  })
}
