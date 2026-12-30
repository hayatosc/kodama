import { preview } from '#shared/lib/preview.js'
import { transcriptView, untoldFailure, type AgentLive } from './transcript.js'

export type News = { key: string; text: string }

const FAILURE_WORDS = '応答できませんでした'

/** What an agent last told the user, as opposed to what it did for a peer or on a quiet schedule. */
export function latestNews(live: AgentLive): News | undefined {
  const { items, reports } = transcriptView(live)
  const reported = new Set([...reports.values()].map(({ entryKey }) => entryKey))
  const start = items.findLastIndex(({ kind }) =>
    ['user', 'peer', 'scheduled', 'event'].includes(kind),
  )
  const origin = items[start]?.kind
  const answers = origin === 'user' || origin === 'event'
  if (origin !== 'peer' && untoldFailure(live) !== undefined)
    return { key: `${items.at(-1)?.key ?? ''}.failure`, text: FAILURE_WORDS }
  for (const item of items.slice(start + 1).toReversed()) {
    if (item.kind === 'failed' && origin !== 'peer') return { key: item.key, text: FAILURE_WORDS }
    if (item.kind === 'assistant' && (answers || reported.has(item.key)))
      return { key: item.key, text: preview(item.text) }
  }
  return undefined
}

/** Passes on news that arrives after the conversation was first seen. */
export function createNewsWatch(tell: (agentId: string, news: News) => void) {
  const told = new Map<string, string | undefined>()
  return (agentId: string, live: AgentLive): void => {
    if (!live.loaded || live.running) return
    const news = latestNews(live)
    const first = !told.has(agentId)
    const before = told.get(agentId)
    told.set(agentId, news?.key)
    if (!first && news && news.key !== before) tell(agentId, news)
  }
}
