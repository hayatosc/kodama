import { int, obj, opt } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolRegistration } from '@earendil-works/pi-durable'
import { text, writingTool } from './common.ts'
import type { MemoryJobDeps } from '../../../memory/extraction/context.ts'
import { readExtractionEntries } from '../../../memory/extraction/entries.ts'

export function extractionTools(deps: MemoryJobDeps): ToolRegistration[] {
  const readEntries = defineTool({
    name: 'read_entries',
    description:
      'Read an extract job oldest first. Follow the returned after and offset values. Only fully read entries can be cited or checkpointed.',
    parameters: obj(
      {
        after: opt(int({ minimum: 0, description: 'Read entries after this ID' })),
        offset: opt(
          int({ minimum: 0, description: 'Continuation offset from the previous read.' }),
        ),
        limit: opt(int({ minimum: 1, maximum: 200 })),
      },
      { open: true },
    ),
    replay: 'safe',
    execute: async ({ after, limit, offset }) => {
      const page = await readExtractionEntries(deps, after, limit, offset)
      return text(page.text)
    },
  })
  const finishExtraction = writingTool(deps, {
    name: 'finish_extraction',
    description: 'Record that the extract job has covered entries through lastEntryId.',
    parameters: obj({ lastEntryId: int({ minimum: 0 }) }, { open: true }),
    operation: (args, job) => {
      if (job.kind !== 'extract') throw new Error('finish_extraction needs an extract job')
      const workspace = job.kind === 'extract' && 'sourceKind' in job
      return {
        type: 'checkpoint',
        agentId: workspace
          ? job.sourceWorkspaceId
          : job.kind === 'extract'
            ? job.sourceAgentId
            : '',
        lastEntryId: Math.max(args.lastEntryId, job.afterEntry),
        ...(workspace ? { sourceKind: 'workspace' as const } : {}),
      }
    },
  })

  return [readEntries, finishExtraction]
}
