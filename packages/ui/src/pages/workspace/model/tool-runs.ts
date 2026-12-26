import type { ToolCallState } from '#entities/message/index.js'
import type { TurnItem } from './transcript.js'

const ACTIONS = new Set([
  'cancel_scheduled_task',
  'contact_agent',
  'create_agent',
  'create_artifact',
  'delete_agent',
  'delete_artifact',
  'manage_agent_schedule',
  'mcp_registration',
  'remember',
  'schedule_task',
  'send_outbox',
  'update_agent_config',
  'update_scheduled_task',
  'write_agent_skill',
])

export type ToolRunItem<T extends TurnItem = TurnItem> = { kind: 'run'; key: string; items: T[] }

export function foldToolRuns<T extends TurnItem>(
  items: readonly T[],
  folds: (item: Extract<T, { kind: 'tool' }>) => boolean,
): (T | ToolRunItem<T>)[] {
  const output: (T | ToolRunItem<T>)[] = []
  let run: T[] = []
  const isTool = (item: T): item is Extract<T, { kind: 'tool' }> => item.kind === 'tool'

  function close(): void {
    const end = run.findLastIndex(isTool) + 1
    const folded = run.slice(0, end)
    const first = folded[0]
    if (first && folded.filter(isTool).length > 1)
      output.push({ kind: 'run', key: `run-${first.key}`, items: folded })
    else output.push(...folded)
    output.push(...run.slice(end))
    run = []
  }

  for (const item of items) {
    if (
      isTool(item)
        ? !ACTIONS.has(item.name) && folds(item)
        : item.kind === 'thinking' && run.length > 0
    ) {
      run.push(item)
      continue
    }
    close()
    output.push(item)
  }
  close()
  return output
}

type Call = {
  name: string
  view: {
    state: ToolCallState
    summary: string
    durationMs: number
    startedAt?: number | undefined
  }
}

export function toolRunView(calls: readonly Call[]): {
  name: string
  summary: string
  running?: { startedAt?: number | undefined; durationMs: number }
} {
  const active = calls.filter(({ view }) => view.state === 'running' || view.state === 'pending')
  const current = active.find(({ view }) => view.state === 'running') ?? active[0]
  if (current) {
    const { summary, startedAt, durationMs } = current.view
    return {
      name: current.name,
      summary: [summary, active.length > 1 && `ほか${active.length - 1}件`]
        .filter(Boolean)
        .join('、'),
      running: { startedAt, durationMs },
    }
  }
  const counts = [...Map.groupBy(calls, ({ name }) => name)].map(
    ([name, same]) => `${name} ${same.length}件`,
  )
  const failed = calls.filter(({ view }) => view.state === 'error').length
  return {
    name: `作業 ${calls.length}件`,
    summary: `${counts.join('、')}${failed > 0 ? `（${failed}件は失敗）` : ''}`,
  }
}
