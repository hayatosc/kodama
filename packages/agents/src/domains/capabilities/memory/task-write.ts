import { int, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { Harness, ToolRegistration } from '@earendil-works/pi-durable'
import { currentRunInputs } from '../../../protocol/input-provenance.ts'
import { memoryDb } from '../../memory/store/db.ts'
import { appliedResult } from '../../memory/store/statements.ts'
import type { OperationResult } from '../../memory/store/statements.ts'
import { visibleTasks, writeTaskProgress } from '../../memory/store/tasks.ts'
import { isTaskSlug } from '../../memory/tasks.ts'
import { updateLocalTasks } from '../../memory/working/always-loaded.ts'
import type { WorkingMemoryDeps } from '../../memory/working/deps.ts'

function taskWriteOpId(agentId: string, slug: string, taskId: string): string {
  return `task:${agentId}:${slug}:${taskId}`
}

async function taskWriteText(
  deps: WorkingMemoryDeps,
  result: OperationResult & { replayed: boolean },
): Promise<string> {
  if (result.status === 'applied') {
    const syncLocalTasks = async () => {
      await updateLocalTasks(deps, await visibleTasks(memoryDb(deps.env.MEMORY_DB), deps.agentId()))
    }
    await (deps.serialize ? deps.serialize(syncLocalTasks) : syncLocalTasks())
  }
  return JSON.stringify(result)
}

export async function taskWriteReceipt(
  deps: WorkingMemoryDeps,
  slug: string,
  taskId: string,
): Promise<string | undefined> {
  if (!isTaskSlug(slug)) return undefined
  const result = await appliedResult(
    memoryDb(deps.env.MEMORY_DB),
    taskWriteOpId(deps.agentId(), slug, taskId),
  )
  return result === undefined ? undefined : taskWriteText(deps, { ...result, replayed: true })
}

export function taskWriteTool(
  deps: WorkingMemoryDeps,
  harness: () => Promise<Harness>,
): ToolRegistration {
  return defineTool({
    name: 'task_write',
    description:
      'Create or update a durable task progress checkpoint (notes, checklist, blockers, completion) so work survives session resets.',
    parameters: obj(
      {
        slug: str({
          minLength: 1,
          maxLength: 64,
          description: 'Lowercase slug (a-z, 0-9, hyphens) identifying the task',
        }),
        title: str({ minLength: 1, maxLength: 128 }),
        status: oneOf(['in_progress', 'blocked', 'completed']),
        summary: str({
          minLength: 1,
          maxLength: 280,
          description: 'One-line current state shown in the always-loaded task index',
        }),
        body: str({
          minLength: 1,
          maxLength: 16_000,
          description: 'Full progress notes, next steps, and blockers',
        }),
        revision: opt(int({ minimum: 1 })),
      },
      { open: true },
    ),
    replay: 'safe',
    execute: async ({ slug, title, status, summary, body, revision }, api, context) => {
      const db = memoryDb(deps.env.MEMORY_DB)
      const inputs = await currentRunInputs(await harness(), context)
      const now = deps.now?.() ?? Date.now()
      const taskId = String(api.taskId)
      deps.checkToolCall?.()
      const result = await writeTaskProgress(
        db,
        {
          opId: taskWriteOpId(deps.agentId(), slug, taskId),
          jobId: taskId,
          runId: String(inputs?.at(-1)?.id ?? taskId),
          actor: deps.agentId(),
          now,
          ...(deps.checkToolCall && { beforeBatch: deps.checkToolCall }),
        },
        {
          agentId: deps.agentId(),
          slug,
          title,
          status,
          summary,
          body,
          ...(revision === undefined ? {} : { revision }),
        },
      )
      return { output: [{ type: 'text', text: await taskWriteText(deps, result) }] }
    },
  })
}
