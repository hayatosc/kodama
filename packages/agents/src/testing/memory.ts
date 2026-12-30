import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { vi } from 'vite-plus/test'
import { openLocalDb } from '../agent/local-db/local.ts'
import { storedMemoryCopy } from '../agent/local-db/memory.repository.ts'
import { uuidv7 } from '../lib/uuid.ts'
import { MEMORY_AGENT_NAME } from '../memory/jobs.ts'
import type { MemoryJob } from '../memory/jobs.ts'
import { agentScope, memoryDb } from '../memory/store/db.ts'
import type { MemoryDb, MemoryRecord } from '../memory/store/db.ts'
import {
  findMemoryRecordById,
  listActiveRecordContents,
} from '../memory/store/records.repository.ts'
import { applyOperation } from '../memory/store/records.service.ts'
import type { NewRecord } from '../memory/store/records.service.ts'
import type { OperationContext } from '../memory/store/statements.repository.ts'
import { refreshAlwaysLoaded, storedMemoryText } from '../memory/working/always-loaded.service.ts'
import {
  isMemoryAgentRequest,
  requestBody,
  textResponse,
  toolCallResponse,
  toolOutputs,
  toolResults,
} from './model.ts'
import type { ToolCall } from './model.ts'

export const db = memoryDb(env.MEMORY_DB)

function prepareLimited(query: string): D1PreparedStatement {
  const statement = env.MEMORY_DB.prepare(query)
  const bind = statement.bind.bind(statement)
  vi.spyOn(statement, 'bind').mockImplementation((...values) => {
    if (values.length > 100) {
      throw new Error(`D1 parameter limit exceeded: ${values.length} > 100`)
    }
    return bind(...values)
  })
  return statement
}

export const parameterLimitedDb: MemoryDb = new Proxy(env.MEMORY_DB, {
  get(target, property) {
    if (property === 'prepare') return prepareLimited
    const value: unknown = Reflect.get(target, property)
    return typeof value === 'function' ? value.bind(target) : value
  },
})

export function afterNextMemoryRecordsRead(
  database: D1Database,
  write: () => Promise<void>,
  skip = 0,
): void {
  const prepare = database.prepare.bind(database)
  let remaining = skip
  const prepareSpy = vi.spyOn(database, 'prepare').mockImplementation((query) => {
    const statement = prepare(query)
    if (!/\bselect\b/i.test(query) || !/\bfrom\s+memory_records\b/i.test(query)) return statement
    if (remaining-- > 0) return statement
    prepareSpy.mockRestore()
    const bind = statement.bind.bind(statement)
    vi.spyOn(statement, 'bind').mockImplementation((...values) => {
      const bound = bind(...values)
      const all = bound.all.bind(bound)
      vi.spyOn(bound, 'all').mockImplementation(async <T = Record<string, unknown>>() => {
        const result = await all<T>()
        await write()
        return result
      })
      return bound
    })
    return statement
  })
}

export const memoryAgent = () => env.AGENTS.getByName(MEMORY_AGENT_NAME)

export function context(now = Date.now()): OperationContext {
  const opId = uuidv7()
  return { opId, jobId: opId, runId: opId, actor: 'test', now }
}

export async function write(
  record: Omit<NewRecord, 'origin' | 'observedAt'> & { observedAt?: number },
): Promise<string> {
  const result = await applyOperation(db, context(), {
    type: 'write',
    record: { origin: 'remember', observedAt: Date.now(), ...record },
  })
  if (result.status !== 'applied') throw new Error(`write ${result.status}`)
  return result.recordId
}

export function record(id: string): Promise<MemoryRecord | undefined> {
  return findMemoryRecordById(db, id)
}

export function activeContents(agentId: string): Promise<string[]> {
  return listActiveRecordContents(db, agentScope(agentId))
}

export function storedAlwaysLoaded(agentId: string): Promise<string> {
  return runInDurableObject(env.AGENTS.getByName(agentId), async (_instance, state) => {
    const local = await openLocalDb(state.storage)
    return storedMemoryCopy(local)?.text ?? ''
  })
}

export function renderedAlwaysLoaded(agentId: string, spaces: string[]): Promise<string> {
  return runInDurableObject(env.AGENTS.getByName(agentId), async (_instance, state) => {
    const local = await openLocalDb(state.storage)
    const memory = {
      env,
      agentId: () => agentId,
      local: () => Promise.resolve(local),
      sharedSpaces: () => Promise.resolve(spaces),
    }
    await refreshAlwaysLoaded(memory)
    return storedMemoryText(memory)
  })
}

/** Extractions left over from other sources run beside the scripted one. */
function jobIdentity(job: MemoryJob): string[] {
  if (job.kind !== 'extract') return [`Job: ${job.kind}`]
  const source =
    'sourceWorkspaceId' in job ? `workspace ${job.sourceWorkspaceId}` : `agent ${job.sourceAgentId}`
  return [`Job: extract, from ${source}`, `entries after ${job.afterEntry}.`]
}

export async function runScriptedJob(job: MemoryJob, calls: readonly ToolCall[]) {
  let last = ''
  const identity = jobIdentity(job)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const body = requestBody(init)
    if (!isMemoryAgentRequest(body)) return textResponse('OK')
    if (!identity.every((part) => body.includes(part))) return textResponse('Finished.')
    last = body
    const call = calls[toolResults(body)]
    return call === undefined ? textResponse('Finished.') : toolCallResponse(call)
  })
  const { jobId } = await memoryAgent().enqueue(job)
  let status = await memoryAgent().jobStatus(jobId)
  for (const deadline = Date.now() + 10_000; status?.status !== 'settled';) {
    if (Date.now() > deadline) throw new Error(`Job ${jobId} did not settle`)
    await new Promise((resolve) => setTimeout(resolve, 50))
    status = await memoryAgent().jobStatus(jobId)
  }
  return { status, outputs: toolOutputs(last) }
}
