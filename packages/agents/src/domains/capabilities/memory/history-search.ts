import { int, obj, opt, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolRegistration } from '@earendil-works/pi-durable'
import { searchHistory } from '../../memory/archive/history.ts'
import type { HistoryResult } from '../../memory/archive/history.ts'
import { memoryDb } from '../../memory/store/db.ts'
import type { WorkingMemoryDeps } from '../../memory/working/deps.ts'

function formatHistory(result: HistoryResult): string {
  const lines: string[] = []
  for (const hit of result.hits) {
    lines.push(
      `Entries #${hit.firstEntry}-#${hit.lastEntry} (${new Date(hit.at).toISOString()}):`,
      hit.text,
    )
  }
  if (lines.length === 0) lines.push('No matching archived history.')
  if (result.nextCursor !== undefined) {
    lines.push(
      `(older history not searched; pass cursor=${result.nextCursor} with the same query to continue)`,
    )
  }
  return lines.join('\n')
}

export function historySearchTool(deps: WorkingMemoryDeps): ToolRegistration {
  return defineTool({
    name: 'history_search',
    description:
      'Search the archived part of this conversation, older than what you can see, for the exact words used. Results are newest first.',
    parameters: obj(
      {
        query: str({ minLength: 1, maxLength: 500 }),
        before: opt(
          int({ minimum: 0, description: 'Only search history older than this time (ms)' }),
        ),
        cursor: opt(
          str({
            minLength: 1,
            maxLength: 500,
            description:
              'Continuation from the previous search with the same query; preserves its time bound',
          }),
        ),
      },
      { open: true },
    ),
    replay: 'safe',
    execute: async ({ query, before, cursor }) => {
      const result = await searchHistory(
        memoryDb(deps.env.MEMORY_DB),
        deps.env.ARCHIVE,
        deps.agentId(),
        query,
        { before, cursor },
      )
      return { output: [{ type: 'text', text: formatHistory(result) }] }
    },
  })
}
