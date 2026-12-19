import { int, obj, opt } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolRegistration } from '@earendil-works/pi-durable'
import { text, writingTool } from './common.ts'
import type { MemoryJobDeps } from '../../../memory/extraction/context.ts'
import { readExtractionEntries } from '../../../memory/extraction/entries.ts'

export function extractionTools(deps: MemoryJobDeps): ToolRegistration[] {
  const readEntries = defineTool({
    name: 'read_entries',
    description: 'Read the source agent entries of an extract job, oldest first.',
    parameters: obj(
      {
        after: opt(int({ minimum: 0, description: 'Read entries after this ID' })),
        limit: opt(int({ minimum: 1, maximum: 200 })),
      },
      { open: true },
    ),
    replay: 'safe',
    execute: async ({ after, limit }) => {
      const page = await readExtractionEntries(deps, after, limit)
      const lines = page.entries.map((entry) => `#${entry.id} ${entry.role}: ${entry.text}`)
      if (page.memories.length) {
        lines.push('Active memories citing this page (for comparison, not new evidence):')
        for (const memory of page.memories) {
          lines.push(
            `- id=${memory.id} revision=${memory.revision} kind=${memory.kind} entries=${memory.firstEntry}-${memory.lastEntry}: ${memory.content}`,
          )
        }
      }
      if (page.moreMemories) {
        lines.push(
          'More active memories cite this page. Use memory_search to compare omitted claims before writing.',
        )
      }
      lines.push(
        page.end ? `(end of entries, through #${page.through})` : `(more after #${page.through})`,
      )
      return text(lines.join('\n'))
    },
  })
  const finishExtraction = writingTool(deps, {
    name: 'finish_extraction',
    description: 'Record that the extract job has covered entries through lastEntryId.',
    parameters: obj({ lastEntryId: int({ minimum: 0 }) }, { open: true }),
    operation: (args, job) => {
      if (job.kind !== 'extract') throw new Error('finish_extraction needs an extract job')
      return {
        type: 'checkpoint',
        agentId: job.sourceAgentId,
        lastEntryId: Math.max(args.lastEntryId, job.afterEntry),
      }
    },
  })

  return [readEntries, finishExtraction]
}
