import { variants } from '#shared/lib/utils.js'

export const RUN_STATES = [
  'live',
  'running',
  'queued',
  'paused',
  'error',
  'done',
  'archived',
] as const

export type RunState = (typeof RUN_STATES)[number]

export const STATUS_WORDS: Record<RunState, string> = {
  live: '稼働中',
  running: '実行中',
  queued: '待機中',
  paused: '一時停止',
  error: '失敗',
  done: '完了',
  archived: 'アーカイブ',
}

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

export type AgentLifecycle =
  | 'provisioning'
  | 'active'
  | 'pausing'
  | 'paused'
  | 'archived'
  | 'deleting'
  | 'deleted'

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

export function isReadable(lifecycle: AgentLifecycle): boolean {
  return (
    lifecycle === 'active' ||
    lifecycle === 'pausing' ||
    lifecycle === 'paused' ||
    lifecycle === 'archived'
  )
}
