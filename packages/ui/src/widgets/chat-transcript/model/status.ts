import { formatToolDisplayName } from '#shared/lib/mcp.js'
import type { AgentIdentity, AgentLook, AgentPose } from '#entities/agent/index.js'
import type { AgentLive } from './transcript.js'

const FAILURES = new Set(['model_error', 'no_model', 'faulted', 'missing_result', 'missing_task'])

export function failed(live: AgentLive): boolean {
  return live.outcome?.status === 'unanswered' && FAILURES.has(live.outcome.reason)
}

export function stoppedInput(live: AgentLive) {
  if (live.running || live.outcome?.status !== 'unanswered' || live.outcome.reason !== 'aborted')
    return undefined
  const inputEntryId = live.outcome.inputEntryId
  if (inputEntryId === undefined) return undefined
  const item = live.items.find((item) => item.entryId === inputEntryId)
  return item?.kind === 'user' ? item : undefined
}

function runningTool(live: AgentLive): string | undefined {
  return Object.entries(live.tools).find(([, tool]) => tool.state === 'running')?.[0]
}

function hasReplyText(live: AgentLive): boolean {
  return live.draft?.some((block) => block?.type === 'text' && block.text) ?? false
}

export function lookOf(
  live: AgentLive,
  at: number,
  rest: AgentPose = 'idle',
): Omit<AgentLook, keyof AgentIdentity> {
  if (live.running) {
    const tool = runningTool(live)
    if (tool !== undefined) {
      return live.tools[tool]?.toolName === 'contact_agent'
        ? { pose: 'idle', prop: 'letter' }
        : { pose: 'work' }
    }
    if (hasReplyText(live)) return { pose: 'write' }
  }
  if (live.flash && live.flash.until > at) return live.flash.look
  if (live.running) return { pose: 'work' }
  if (failed(live)) return { pose: 'error' }
  if (live.outcome?.status === 'unanswered' && live.outcome.reason !== 'aborted') {
    return { pose: 'tilt', mark: '?' }
  }
  return { pose: rest }
}

export function activityOf(
  live: AgentLive,
  nameOf: (target: string) => string = (target) => target,
  toolNameOf: (name: string) => string = formatToolDisplayName,
): string | undefined {
  if (!live.running) return failed(live) ? '応答できませんでした' : undefined
  const tool = runningTool(live)
  if (tool !== undefined) {
    const call = live.items.find((item) => item.key === tool)
    if (call?.kind !== 'tool') return 'ツールを実行中'
    const target = call.args['target']
    if (call.name === 'contact_agent' && typeof target === 'string')
      return `${nameOf(target)} の返信待ち`
    return `${toolNameOf(call.name)} を実行中`
  }
  if (hasReplyText(live)) return '返答を作成しています'
  const thinking = live.draft
    ?.findLast((block) => block?.type === 'thinking' && block.text)
    ?.text.trim()
    .split('\n')
    .at(-1)
  return thinking || '考えています'
}

export function workingCue(live: AgentLive, awaitingEcho = false): 'none' | 'pill' | 'typing' {
  if (!live.running) return 'none'
  if (live.draft?.some((block) => block?.text)) return 'none'
  if (
    Object.values(live.tools).some((tool) => tool.state === 'running' || tool.state === 'pending')
  )
    return 'none'
  const last = live.items.at(-1)
  if (last?.kind === 'thinking' && !awaitingEcho) return 'typing'
  if (
    !awaitingEcho &&
    (last?.kind === 'assistant' || last?.kind === 'failed' || last?.kind === 'attempt-error')
  )
    return 'none'
  return 'pill'
}
