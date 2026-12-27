import { safeFailure } from '../../lib/errors.ts'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { Harness } from '@earendil-works/pi-durable'
import type { Extension, HarnessOptions, Storage } from '@earendil-works/pi-durable'
import { openDurableObjectSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/cloudflare'

const context = BACKGROUND_CONTEXT
const harnessStorages = new WeakMap<Harness, Storage>()

export function harnessStorage(harness: Harness): Storage | undefined {
  return harnessStorages.get(harness)
}

const MODEL_REQUEST_TIMEOUT_MS = 300_000

export const RETRY_POLICY = {
  enabled: true,
  maxRetries: Number.MAX_SAFE_INTEGER,
  baseDelayMs: 2_000,
  maxAgentDelayMs: 30_000,
}

export const BOUNDED_RETRY_POLICY = { ...RETRY_POLICY, maxRetries: 3 }

export function harnessSettings(extensions: readonly Extension[]): HarnessOptions['settings'] {
  return {
    extensions: [...extensions],
    documentRetentionMs: 0,
    contextRetentionMs: 0,
    stream: { timeoutMs: MODEL_REQUEST_TIMEOUT_MS },
    retry: RETRY_POLICY,
  }
}

export async function openHarness(
  ctx: DurableObjectState,
  options: HarnessOptions,
  prepare: (harness: Harness) => Promise<void>,
): Promise<Harness> {
  const storage = await openDurableObjectSqliteStorage(ctx.storage)
  const harness = await Harness.open(
    storage,
    {
      ...options,
      onReport: (error) => console.error('Agent background task failed', safeFailure(error)),
    },
    context,
  )
  harnessStorages.set(harness, storage)
  void harness.closed.then((end) => {
    if (end.kind === 'failed') ctx.abort('Agent storage failed')
  })
  try {
    await prepare(harness)
    return harness
  } catch (error) {
    await harness.close(context)
    throw error
  }
}

export async function isIdle(harness: Harness): Promise<boolean> {
  const { tasks, submissions } = await harness.inspect(context)
  return tasks.length === 0 && submissions.length === 0
}

export async function waitForAllTasks(harness: Harness): Promise<void> {
  for (;;) {
    const { tasks, submissions } = await harness.inspect(context)
    if (tasks.length === 0 && submissions.length === 0) return
    await Promise.all(tasks.map((task) => harness.waitForTask(task.record.id, context)))
    if (tasks.length === 0) await (await harness.root(context)).waitForIdle(context)
  }
}

export function exclusiveSection(
  ctx: DurableObjectState,
  harness: Harness,
  check: (harness: Harness) => Promise<boolean>,
  mutate: () => void,
  reopen: () => Promise<Harness>,
): Promise<{ harness: Harness; mutated: boolean }> {
  return ctx.blockConcurrencyWhile(async () => {
    if (!(await check(harness))) return { harness, mutated: false }
    await harness.close(context)
    ctx.storage.transactionSync(mutate)
    return { harness: await reopen(), mutated: true }
  })
}
