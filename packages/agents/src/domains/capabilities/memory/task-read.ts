import { obj, opt, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolRegistration } from '@earendil-works/pi-durable'
import { memoryDb } from '../../memory/store/db.ts'
import { listTaskProgress, readTaskProgress } from '../../memory/store/tasks.ts'
import { isTaskSlug } from '../../memory/tasks.ts'
import type { WorkingMemoryDeps } from '../../memory/working/deps.ts'
import { LARGE_TOOL_OUTPUT_BYTES, toolList } from '../../../shared/tool-output.ts'

export function taskReadTool(deps: WorkingMemoryDeps): ToolRegistration {
  return defineTool({
    name: 'task_read',
    outputLimits: { maxBytes: LARGE_TOOL_OUTPUT_BYTES },
    description:
      'Read full notes of one task checkpoint by slug, or omit slug to list active and completed tasks. Follow the cursor to continue the list.',
    parameters: obj(
      {
        slug: opt(str({ minLength: 1, maxLength: 64 })),
        cursor: opt(str({ pattern: '^[0-9]{1,16}:[a-z0-9-]{1,64}$' })),
      },
      { open: true },
    ),
    replay: 'safe',
    execute: async ({ slug, cursor }) => {
      const db = memoryDb(deps.env.MEMORY_DB)
      if (slug !== undefined) {
        const row = isTaskSlug(slug) ? await readTaskProgress(db, deps.agentId(), slug) : undefined
        if (!row) throw new Error(`No task checkpoint named ${slug}`)
        return {
          output: [
            {
              type: 'text',
              text: JSON.stringify({
                slug: row.slug,
                title: row.title,
                status: row.status,
                revision: row.revision,
                summary: row.summary,
                body: row.body,
                updatedAt: row.updatedAt,
              }),
            },
          ],
        }
      }
      const limit = 50
      const [at, last] = cursor?.split(':') ?? []
      const before = last ? { updatedAt: Number(at), slug: last } : undefined
      if (before && !Number.isSafeInteger(before.updatedAt))
        throw new TypeError('Invalid task cursor')
      const rows = await listTaskProgress(db, deps.agentId(), { limit: limit + 1, before })
      const listing = toolList(
        rows,
        limit,
        (row) =>
          `- [${row.status}] ${row.slug} (rev ${row.revision}): ${row.title} — ${row.summary}`,
        (row) => `${row.updatedAt}:${row.slug}`,
      )
      return { output: [{ type: 'text', text: listing || 'No task checkpoints.' }] }
    },
  })
}
