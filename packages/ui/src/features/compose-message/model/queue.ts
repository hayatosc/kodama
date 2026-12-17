import type { AgentEvent } from '@kodama/agents/protocol'

export type QueuedMessage = {
  submissionId: number
  mode: Exclude<Extract<AgentEvent, { type: 'inbox_update' }>['items'][number]['mode'], 'write'>
  text: string
}
