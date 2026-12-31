import { markdownTrees } from '#shared/lib/streamdown/trees.js'
import { applyEvent, emptyLive, type AgentLive } from './transcript.js'
import type { AgentEvent } from '@kodama/agents/protocol'
import type { Root } from 'hast'

export const OPENING_ITEMS = 40

export type OpeningTranscript = { live: AgentLive; prose: Record<string, Root[]> }

export function openingTranscriptOf(
  snapshot: Extract<AgentEvent, { type: 'snapshot' }>,
  at: number,
): OpeningTranscript {
  const { unmatched: _unmatched, ...live } = applyEvent(emptyLive(), snapshot, at)
  const items = live.items.slice(-OPENING_ITEMS)
  const keys = new Set(items.map((item) => item.key))
  return {
    live: {
      ...live,
      items,
      tools: Object.fromEntries(Object.entries(live.tools).filter(([key]) => keys.has(key))),
    },
    prose: Object.fromEntries(
      items.flatMap((item) =>
        item.kind === 'peer' || (item.kind === 'assistant' && !item.plain)
          ? [[item.key, markdownTrees(item.text, `${item.key}-`)]]
          : [],
      ),
    ),
  }
}
