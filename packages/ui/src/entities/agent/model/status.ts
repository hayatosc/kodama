/**
 * An agent's run state as the UI shows it: the word for each state and how a registry lifecycle
 * state maps onto one.
 *
 * @module
 */

import { variants } from '#shared/lib/utils.js'

/** Every run state, in the order the stories show them. */
export const RUN_STATES = [
  'live',
  'running',
  'queued',
  'paused',
  'error',
  'done',
  'archived',
] as const

/** What an agent is doing now, shown by a dot's color and shape and a word. */
export type RunState = (typeof RUN_STATES)[number]

/** The word each state shows when the caller passes no label. */
export const STATUS_WORDS: Record<RunState, string> = {
  live: '稼働中',
  running: '実行中',
  queued: '待機中',
  paused: '一時停止',
  error: '失敗',
  done: '完了',
  archived: 'アーカイブ',
}

/**
 * The color of a state's word written out beside what the agent is doing, as in the sidebar's
 * main row and the phone's app bar. Only the states that need attention are tinted.
 */
export const statusTextVariants = variants({
  variants: {
    status: {
      live: 'text-live',
      running: 'text-running',
      error: 'text-destructive',
      queued: '',
      paused: '',
      done: '',
      archived: '',
    },
  },
})

/**
 * A registry lifecycle state, as `AgentStatus` in packages/agents/src/protocol.ts names it. It is
 * repeated here because the UI reaches the agents only through RPC and imports none of its code.
 */
export type AgentLifecycle =
  | 'provisioning'
  | 'active'
  | 'pausing'
  | 'paused'
  | 'archived'
  | 'deleting'
  | 'deleted'

/** The run state a lifecycle state shows as. */
export function runStateOf(lifecycle: AgentLifecycle): RunState {
  switch (lifecycle) {
    case 'active':
      return 'live'
    case 'provisioning':
    case 'pausing':
      return 'running'
    case 'paused':
      return 'paused'
    case 'archived':
    case 'deleted':
      return 'archived'
    case 'deleting':
      return 'error'
  }
}

/** Whether `subscribe` and the other reads admit an agent in this state (docs/agents.md — Lifecycle). */
export function isReadable(lifecycle: AgentLifecycle): boolean {
  return (
    lifecycle === 'active' ||
    lifecycle === 'pausing' ||
    lifecycle === 'paused' ||
    lifecycle === 'archived'
  )
}
