/**
 * The messages waiting behind the agent's current run.
 *
 * @module
 */

import type { AgentEvent } from '@kodama/agents/protocol'

/** An admitted inbox item, with its boundary mode and this screen’s copy of the text. */
export type QueuedMessage = {
  submissionId: number
  mode: Exclude<Extract<AgentEvent, { type: 'inbox_update' }>['items'][number]['mode'], 'write'>
  text: string
}
