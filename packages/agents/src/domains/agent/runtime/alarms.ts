import { safeFailure } from '../../../shared/errors.ts'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type {
  ConversationId,
  Harness,
  SubmissionRecord,
  TaskId,
  TaskInspection,
} from '@earendil-works/pi-durable'

export type AlarmPurpose =
  | 'recovery'
  | 'schedule'
  | 'contact'
  | 'extract'
  | 'workspace-extract'
  | 'prune'
  | 'jobs'
  | 'artifacts'
  | 'outbox'
  | 'inbox'
  | 'chat-archive'

const KEY_PREFIX = 'kodama:alarm:'
const PURPOSES: readonly AlarmPurpose[] = [
  'recovery',
  'schedule',
  'contact',
  'extract',
  'workspace-extract',
  'jobs',
  'prune',
  'artifacts',
  'outbox',
  'inbox',
  'chat-archive',
]
const CLAIM_PREFIX = 'kodama:alarm-claim:'
const RETRY_MS = 60_000

export interface AlarmClaim {
  purpose: AlarmPurpose
  id: string
  retryAt: number
}

async function syncAlarm(tx: DurableObjectTransaction): Promise<void> {
  const times: number[] = []
  for (const purpose of PURPOSES) {
    const claim = await tx.get<AlarmClaim>(CLAIM_PREFIX + purpose)
    const pending = await tx.get<number>(KEY_PREFIX + purpose)
    const at = claim?.retryAt ?? pending
    if (at !== undefined) times.push(at)
  }
  if (times.length === 0) await tx.deleteAlarm()
  else await tx.setAlarm(Math.min(...times))
}

export function setAlarm(
  storage: DurableObjectStorage,
  purpose: AlarmPurpose,
  at: number | undefined,
): Promise<void> {
  return storage.transaction(async (tx) => {
    if (at === undefined) await tx.delete(KEY_PREFIX + purpose)
    else await tx.put(KEY_PREFIX + purpose, at)
    await syncAlarm(tx)
  })
}

export function alarmAt(storage: DurableObjectStorage, purpose: AlarmPurpose): number | undefined {
  return storage.kv.get<number>(KEY_PREFIX + purpose)
}

export async function setAlarmNoLaterThan(
  storage: DurableObjectStorage,
  purpose: AlarmPurpose,
  at: number,
): Promise<void> {
  await storage.transaction(async (tx) => {
    const current = await tx.get<number>(KEY_PREFIX + purpose)
    if (current === undefined || current > at) await tx.put(KEY_PREFIX + purpose, at)
    await syncAlarm(tx)
  })
}

export async function claimDueAlarms(
  storage: DurableObjectStorage,
  now: number,
): Promise<AlarmClaim[]> {
  return storage.transaction(async (tx) => {
    const due: { purpose: AlarmPurpose; at: number; retry: boolean }[] = []
    for (const purpose of PURPOSES) {
      const claim = await tx.get<AlarmClaim>(CLAIM_PREFIX + purpose)
      const pending = await tx.get<number>(KEY_PREFIX + purpose)
      const at = claim?.retryAt ?? pending
      if (at !== undefined && at <= now) due.push({ purpose, at, retry: claim !== undefined })
    }
    due.sort((a, b) => a.at - b.at)
    const claims: AlarmClaim[] = []
    for (const { purpose, retry } of due) {
      const claim = { purpose, id: crypto.randomUUID(), retryAt: now + RETRY_MS }
      if (!retry) await tx.delete(KEY_PREFIX + purpose)
      await tx.put(CLAIM_PREFIX + purpose, claim)
      claims.push(claim)
    }
    await syncAlarm(tx)
    return claims
  })
}

export async function acknowledgeAlarm(
  storage: DurableObjectStorage,
  claim: AlarmClaim,
): Promise<void> {
  await storage.transaction(async (tx) => {
    const current = await tx.get<AlarmClaim>(CLAIM_PREFIX + claim.purpose)
    if (current?.id === claim.id) await tx.delete(CLAIM_PREFIX + claim.purpose)
    await syncAlarm(tx)
  })
}

export async function dispatchAlarms(
  storage: DurableObjectStorage,
  now: number,
  handle: (purpose: AlarmPurpose) => Promise<void>,
): Promise<void> {
  for (const claim of await claimDueAlarms(storage, now)) {
    try {
      await handle(claim.purpose)
    } catch (error) {
      console.error('Alarm purpose failed', claim.purpose, safeFailure(error))
      continue
    }
    await acknowledgeAlarm(storage, claim)
  }
}

const RECOVERY_DELAY_MS = 60_000

export function armRecovery(storage: DurableObjectStorage): Promise<void> {
  return setAlarm(storage, 'recovery', Date.now() + RECOVERY_DELAY_MS)
}

interface RecoveryRefresh {
  harness: Harness
  storage: DurableObjectStorage
  watching: Set<TaskId>
  onIdle: () => Promise<void>
  refreshAgain: () => Promise<void>
}

function strandedConversations(
  tasks: readonly TaskInspection[],
  submissions: readonly SubmissionRecord[],
): ConversationId[] {
  const busy = new Set(tasks.map((task) => task.record.conversationId))
  const stranded = new Set<ConversationId>()
  for (const submission of submissions) {
    if (submission.status === 'queued' && !busy.has(submission.conversationId)) {
      stranded.add(submission.conversationId)
    }
  }
  return [...stranded]
}

export async function refreshRecovery(refresh: RecoveryRefresh): Promise<void> {
  const { harness, watching } = refresh
  const attempted = new Set<ConversationId>()
  for (;;) {
    const { tasks, submissions } = await harness.inspect(BACKGROUND_CONTEXT)
    const runnable = tasks.filter((task) => task.state.kind !== 'blocked')
    if (runnable.length === 0) {
      const stranded = strandedConversations(tasks, submissions).filter((id) => !attempted.has(id))
      if (stranded.length === 0) {
        if (attempted.size > 0) {
          await armRecovery(refresh.storage)
          return
        }
        await setAlarm(refresh.storage, 'recovery', undefined)
        await refresh.onIdle()
        return
      }
      for (const id of stranded) {
        attempted.add(id)
        const conversation = await harness.conversation(id, BACKGROUND_CONTEXT)
        await conversation?.submit(
          { type: 'write', entry: { kind: 'kodama.queue-place', edits: [] } },
          BACKGROUND_CONTEXT,
        )
      }
      continue
    }
    await armRecovery(refresh.storage)
    for (const task of runnable) {
      const id = task.record.id
      if (watching.has(id)) continue
      watching.add(id)
      void harness
        .waitForTask(id, BACKGROUND_CONTEXT)
        .then(refresh.refreshAgain)
        .catch((error: unknown) => console.error('Agent recovery failed', safeFailure(error)))
        .finally(() => watching.delete(id))
    }
    return
  }
}
