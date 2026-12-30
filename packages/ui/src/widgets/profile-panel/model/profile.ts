import { MEMORY_KIND_WORDS } from '#shared/lib/memory.js'
import { searchKey } from '#shared/lib/search.js'
import type { AgentLook, RunState } from '#entities/agent/index.js'
import type {
  AgentSettings,
  ManageScheduledTaskRequest,
  MemoryView,
  ScheduledTaskView,
} from '@kodama/agents/protocol'

export type ProfileAgent = {
  displayName: string
  agentId: string
  status: RunState
  avatar: AgentLook
}

export const MEMORY_ORIGIN_WORDS: Record<MemoryView['origin'], string> = {
  remember: '依頼から',
  extraction: '会話から',
  consolidation: '整理から',
  shared: '共有から',
}

export type ToolPolicy = NonNullable<AgentSettings['toolPolicy']>[string]

export type AgentTool = {
  name: string
  description: string
  enabled: boolean
  policy: ToolPolicy
  standardPolicy?: Exclude<ToolPolicy, 'deny'>
  external?: boolean
  writeConfirmation?: 'auto' | 'ask' | 'mixed'
  locked?: boolean
}

export type ReservationMove = ManageScheduledTaskRequest['operation']

export function reservationMoves(task: ScheduledTaskView, now: number): ReservationMove[] {
  if (task.state === 'active')
    return task.rule.kind === 'once' || task.nextDue === undefined
      ? ['cancel']
      : ['pause', 'cancel']
  return hasRunsAhead(task.rule, now) ? ['resume', 'cancel'] : ['cancel']
}

function hasRunsAhead(rule: ScheduledTaskView['rule'], now: number): boolean {
  const last = rule.kind === 'once' ? rule.start : rule.end
  return last === undefined || last > now
}

/** The move that makes a cancelled reservation what it was before. */
export function undoOfCancel(
  before: Pick<ScheduledTaskView, 'rule' | 'state'>,
  now: number,
): ReservationMove | undefined {
  if (!hasRunsAhead(before.rule, now)) return undefined
  return before.state === 'paused' ? 'pause' : 'resume'
}

export function currentTasks(tasks: readonly ScheduledTaskView[]): ScheduledTaskView[] {
  return tasks
    .filter((task) => task.state === 'active' || task.state === 'paused')
    .sort((a, b) => {
      if (a.state !== b.state) return a.state === 'active' ? -1 : 1
      return (a.nextDue ?? Number.MAX_SAFE_INTEGER) - (b.nextDue ?? Number.MAX_SAFE_INTEGER)
    })
}

export function formatMemoryDate(at: number): string {
  const date = new Date(at)
  return `${date.getMonth() + 1}/${date.getDate()}`
}

export type MemoryRevision = { memoryId: string; content: string; expected: string }
export type MemoryDrafts = Readonly<
  Record<string, { content: string; expected: string; saving: boolean }>
>

export function filterMemories<T extends Pick<MemoryView, 'content' | 'kind'>>(
  memories: readonly T[],
  query: string,
): T[] {
  const needle = searchKey(query)
  if (!needle) return [...memories]
  return memories.filter(
    (memory) =>
      searchKey(memory.content).includes(needle) || MEMORY_KIND_WORDS[memory.kind].includes(needle),
  )
}
