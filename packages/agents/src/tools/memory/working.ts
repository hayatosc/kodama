import { int, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { Harness, ToolRegistration } from '@earendil-works/pi-durable'
import { currentRunInputs, operatorInput } from '../../agent/runtime/inputs.ts'
import { searchHistory } from '../../memory/archive/history.ts'
import type { HistoryHit, HistoryResult } from '../../memory/archive/history.ts'
import { searchSummarized } from '../../memory/summarized.ts'
import { isSkillName } from '../../memory/skills.ts'
import { useSkill, visibleSkills } from '../../memory/store/skills.service.ts'
import { promptRecords } from '../../memory/store/records.repository.ts'
import { MEMORY_AGENT_NAME } from '../../memory/jobs.ts'
import { appliedResult } from '../../memory/store/statements.repository.ts'
import type { OperationResult } from '../../memory/store/statements.repository.ts'
import { isTaskSlug } from '../../memory/tasks.ts'
import {
  listTaskProgress,
  readTaskProgress,
  visibleTasks,
  writeTaskProgress,
} from '../../memory/store/tasks.service.ts'
import { updateLocalTasks } from '../../memory/working/always-loaded.service.ts'
import { memoryDb, readableScopes, RECORD_KINDS } from '../../memory/store/db.ts'
import { searchMemory } from '../../memory/store/search.service.ts'
import { requestRemember } from '../../memory/working/remember.service.ts'
import type { WorkingMemoryDeps } from '../../memory/working/deps.ts'
import { containsWords } from '../../lib/comparable-text.ts'
import { LARGE_TOOL_OUTPUT_BYTES, toolList } from '../../lib/tool-output.ts'
import { skillCursor, skillOffset, skillPage, skillText } from './skill-pages.ts'

export function memorySearchTool(deps: WorkingMemoryDeps): ToolRegistration {
  return defineTool({
    name: 'memory_search',
    description:
      'Search your long-term memory and the shared memory for facts, instructions, events, and tasks saved earlier.',
    parameters: obj({ query: str({ minLength: 1, maxLength: 500 }) }, { open: true }),
    replay: 'safe',
    execute: async ({ query }) => {
      const spaces = await deps.sharedSpaces()
      deps.checkToolCall?.()
      const records = await searchMemory(memoryDb(deps.env.MEMORY_DB), {
        query,
        scopes: readableScopes(deps.agentId(), spaces, deps.workspaceId?.()),
        forAgent: deps.agentId(),
        now: deps.now?.() ?? Date.now(),
      })
      const lines =
        records.length === 0
          ? 'No matching memory.'
          : records.map((record) => `- [${record.kind}] ${record.content}`).join('\n')
      return { output: [{ type: 'text', text: lines }] }
    },
  })
}

export function memoryInspectionTools(deps: WorkingMemoryDeps): ToolRegistration[] {
  return [
    defineTool({
      name: 'memory_list',
      outputLimits: { maxBytes: LARGE_TOOL_OUTPUT_BYTES },
      description:
        'List up to ten high-priority active memories visible to this agent. Use memory_search for a specific topic.',
      replay: 'safe',
      parameters: obj({}, { open: true }),
      execute: async () => {
        const scopes = readableScopes(
          deps.agentId(),
          await deps.sharedSpaces(),
          deps.workspaceId?.(),
        )
        deps.checkToolCall?.()
        const records = await promptRecords(
          memoryDb(deps.env.MEMORY_DB),
          deps.agentId(),
          scopes,
          scopes,
          10,
          RECORD_KINDS,
        )
        const memories = records.map(
          ({ id, kind, content, origin, revision, observedAt, updatedAt }) => ({
            id,
            kind,
            content,
            origin,
            revision,
            observedAt,
            updatedAt,
          }),
        )
        return { output: [{ type: 'text', text: JSON.stringify({ memories }) }] }
      },
    }),
    defineTool({
      name: 'list_skills',
      description:
        'List currently visible skill names and descriptions. Pass nextCursor as cursor to continue. Use skill_read for the procedure.',
      replay: 'safe',
      parameters: obj({ cursor: skillCursor }, { open: true }),
      execute: async ({ cursor }) => {
        const skills = await visibleSkills(memoryDb(deps.env.MEMORY_DB), deps.agentId())
        const page = skillPage(
          cursor ? skills.filter(({ name }) => name.localeCompare(cursor) > 0) : skills,
        )
        return { output: [{ type: 'text', text: JSON.stringify(page) }] }
      },
    }),
    defineTool({
      name: 'memory_job_status',
      description:
        'Check this agent’s asynchronous remember job by jobId. Only a settled persisted outcome confirms a write. Do not poll in a tight loop.',
      replay: 'safe',
      parameters: obj({ jobId: str({ pattern: '^[a-f0-9]{64}$' }) }, { open: true }),
      execute: async ({ jobId }) => {
        const job = await deps.env.AGENTS.getByName(MEMORY_AGENT_NAME).jobStatus(
          jobId,
          deps.agentId(),
        )
        return { output: [{ type: 'text', text: JSON.stringify(job ?? { status: 'not_found' }) }] }
      },
    }),
  ]
}

function formatHistory(recent: readonly HistoryHit[], result: HistoryResult): string {
  const lines: string[] = []
  for (const hit of [...recent, ...result.hits]) {
    lines.push(
      `Entries #${hit.firstEntry}-#${hit.lastEntry} (${new Date(hit.at).toISOString()}):`,
      hit.text,
    )
  }
  if (lines.length === 0)
    lines.push('No matching earlier messages. Try other words that were probably used.')
  if (result.nextCursor !== undefined) {
    lines.push(
      `(older history not searched; pass cursor=${result.nextCursor} with the same query to continue)`,
    )
  }
  return lines.join('\n')
}

export function historySearchTool(
  deps: WorkingMemoryDeps,
  harness: () => Promise<Harness>,
): ToolRegistration {
  return defineTool({
    name: 'history_search',
    description:
      'Search the full text of the earlier part of this conversation that you can no longer see or know only from a summary. A summary leaves out details: when the user asks for something said or answered earlier and you cannot see its exact text, such as a name, a number, or an earlier answer to repeat, search here before you answer instead of recreating it or saying that you do not know. Use a few words that were probably used then.',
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
      const recent =
        cursor === undefined ? await searchSummarized(await harness(), query, before) : []
      deps.checkToolCall?.()
      const result = await searchHistory(
        memoryDb(deps.env.MEMORY_DB),
        deps.env.ARCHIVE,
        deps.agentId(),
        query,
        { before, cursor },
      )
      return { output: [{ type: 'text', text: formatHistory(recent, result) }] }
    },
  })
}

export const REMEMBER_DESCRIPTION =
  'Keep durable facts, standing instructions, decisions with reasons, corrections, or lessons learned in long-term memory. Use task_write for active multi-step task progress and for the entries of a record the user keeps adding to, such as expenses or weights; never store guesses, secrets, or one-off requests.'

export function rememberReceipt(jobId: string): string {
  return JSON.stringify({
    status: 'accepted',
    jobId,
    message:
      'Asynchronous request only. Saving continues in the background and is not necessarily searchable yet. Tell the user you will remember it, without calling memory_job_status now. If they later ask whether it was saved, call it with this jobId before you answer.',
  })
}

export function rememberTool(
  deps: WorkingMemoryDeps,
  harness: () => Promise<Harness>,
): ToolRegistration {
  return defineTool({
    name: 'remember',
    description: `${REMEMBER_DESCRIPTION} When the user asks you to remember something, however brief, call this before you answer: saying that you will remember it saves nothing.`,
    parameters: obj(
      {
        content: str({ minLength: 1, maxLength: 2_000 }),
        asked: opt(
          str({
            minLength: 1,
            maxLength: 200,
            description:
              "When the user's current message asks you to remember this: the words that ask, copied from it. Leave out when you save on your own judgment.",
          }),
        ),
      },
      { open: true },
    ),
    replay: 'safe',
    execute: async ({ content, asked }, api, context) => {
      const status = await requestRemember(deps, String(api.taskId), content, async () => {
        const inputs = await currentRunInputs(await harness(), context)
        if (!inputs) throw new Error('Remember requires an active execution')
        const anchor =
          inputs.findLast((entry) => operatorInput(entry) !== undefined) ?? inputs.at(-1)
        if (!anchor) throw new Error('Not saved: no user message to attribute it to')
        const said = operatorInput(anchor)?.content
        return {
          entry: anchor.id,
          ownerAsked: asked !== undefined && said !== undefined && containsWords(said, asked),
        }
      })
      return {
        output: [
          {
            type: 'text',
            text: rememberReceipt(status.jobId),
          },
        ],
        details: { jobId: status.jobId },
      }
    },
  })
}

export function skillReadTool(deps: WorkingMemoryDeps): ToolRegistration {
  return defineTool({
    name: 'skill_read',
    description:
      'Read a listed skill by name. Follow continuation offsets until the procedure is complete.',
    parameters: obj(
      { name: str({ minLength: 1, maxLength: 64 }), offset: skillOffset },
      { open: true },
    ),
    replay: 'safe',
    execute: async ({ name, offset }) => {
      const body = isSkillName(name)
        ? await useSkill(
            memoryDb(deps.env.MEMORY_DB),
            deps.agentId(),
            name,
            deps.now?.() ?? Date.now(),
          )
        : undefined
      if (body === undefined) throw new Error(`No skill named ${name}`)
      return { output: [{ type: 'text', text: skillText(body, offset) }] }
    },
  })
}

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
      'Create or update a durable task progress checkpoint (notes, checklist, blockers, completion) so work survives session resets. It is also where you keep a record the user adds to over days, such as household expenses, weights or a to-do list: one in_progress checkpoint per record, one dated line per entry. For the next entry pass only add, and to correct or remove one pass replace: this saves it, so say that it is recorded. To delete a record, pass a body without any of its entries, with status completed. Before you give totals or make a file from a record, get every entry with task_read.',
    parameters: obj(
      {
        slug: str({
          minLength: 1,
          maxLength: 64,
          description: 'Lowercase slug (a-z, 0-9, hyphens) identifying the task',
        }),
        title: str({
          minLength: 1,
          maxLength: 128,
          description: 'Short user-facing title of the work',
        }),
        status: oneOf(['in_progress', 'blocked', 'completed']),
        summary: str({
          minLength: 1,
          maxLength: 280,
          description:
            'One-line user-facing update with the latest result, next step or blocker. Keep internal notes in the body.',
        }),
        body: opt(
          str({
            minLength: 1,
            maxLength: 16_000,
            description:
              'Full progress notes, next steps, and blockers. Replaces the saved notes; leave out when you pass add or replace',
          }),
        ),
        add: opt(
          str({
            minLength: 1,
            maxLength: 16_000,
            description: 'Lines to put at the end of the saved notes',
          }),
        ),
        replace: opt(
          obj({
            text: str({ minLength: 1, description: 'Exact text of the saved notes' }),
            with: str({ description: 'What to put there; empty removes it' }),
          }),
        ),
        revision: opt(int({ minimum: 1 })),
      },
      { open: true },
    ),
    replay: 'safe',
    execute: async (
      { slug, title, status, summary, body, add, replace, revision },
      api,
      context,
    ) => {
      if (body === undefined && add === undefined && replace === undefined)
        throw new TypeError('Pass body, add or replace')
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
          ...(body !== undefined && { body }),
          ...(add !== undefined && { add }),
          ...(replace && { replace }),
          ...(revision === undefined ? {} : { revision }),
        },
      )
      return { output: [{ type: 'text', text: await taskWriteText(deps, result) }] }
    },
  })
}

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
        if (!row) return { output: [{ type: 'text', text: `No task checkpoint named ${slug}.` }] }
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
