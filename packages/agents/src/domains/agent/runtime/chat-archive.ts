/** Versioned chat diagnostics; immutable gzip JSONL batches under the agent's purge prefix. @module */
import manifest from '../../../../package.json' with { type: 'json' }
import type { AgentEnv } from '../../../env.ts'
import { sha256Hex } from '../../../shared/hash.ts'
import {
  acknowledgeChatBatch,
  claimChatBatch,
  pendingChatSteps,
  privateChatBody,
  recordChatStep,
  type RecordChat,
} from '../../object-storage/chat.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { alarmAt, setAlarmNoLaterThan } from './alarms.ts'
import { CONFIG_VERSION_KEY, PENDING_CONFIG_KEY, type PushedConfig } from './config-apply.ts'

type RuntimeEnv = Pick<AgentEnv, 'WORKER_VERSION' | 'HARNESS_COMMIT'>

export function runtimeVersion(db: LocalDb, env: RuntimeEnv) {
  return {
    workerVersion: env.WORKER_VERSION.id,
    commit: /^[a-f0-9]{40}$/u.test(env.HARNESS_COMMIT) ? env.HARNESS_COMMIT : null,
    piDurable: manifest.dependencies['@earendil-works/pi-durable'],
    configVersion: db.kv.get<number>(CONFIG_VERSION_KEY) ?? 0,
    // A pending configuration may already narrow permissions while the model is running.
    pendingConfigVersion: db.kv.get<PushedConfig>(PENDING_CONFIG_KEY)?.version,
  }
}

/** Pin the running build and the settings effective when each event occurs. */
export function chatRecorder(db: LocalDb, env: RuntimeEnv): RecordChat {
  return (ids, step, speech) => recordChatStep(db, ids, step, runtimeVersion(db, env), speech)
}

/** Coalesce ordinary turns without moving the deadline forward on every new message. */
export async function scheduleChatArchive(db: LocalDb) {
  if (alarmAt(db, 'chat-archive') === undefined && pendingChatSteps(db)) {
    await setAlarmNoLaterThan(db, 'chat-archive', Date.now() + 60_000)
  }
}

/** A failed write or readback leaves both the pinned range and the alarm claim for retry. */
export async function archiveChatBatch(
  db: LocalDb,
  bucket: R2Bucket,
  agentId: string,
  namespace: string = agentId,
  workId?: string,
) {
  const scope = workId === undefined ? {} : { workId }
  const batch = claimChatBatch(db)
  if (!batch) return
  const { first, last, events, speech, payloads } = batch
  const suffix = `v1/${String(first).padStart(16, '0')}-${last}.jsonl.gz`
  // A concurrent exporter can acknowledge this range and delete its chunks at the first await.
  const bodies = payloads.map((row) => ({ agentId, ...scope, ...privateChatBody(db, row) }))
  const messages = speech.map((line) => {
    const event = events[line.seq - first]
    if (!event) throw new Error('Chat message outside archive range')
    return {
      agentId,
      ...scope,
      ...line,
      at: event.at,
      submissionIds: event.submissionIds,
    }
  })
  if (events.length)
    await writeVerified(
      bucket,
      `archive/${namespace}/diagnostics/${suffix}`,
      events.map((event) => ({ agentId, ...scope, ...event })),
    )
  if (messages.length)
    await writeVerified(bucket, `archive/${namespace}/messages/${suffix}`, messages)
  const start = bodies[0]
  const end = bodies.at(-1)
  if (start && end)
    await writeVerified(
      bucket,
      `archive/${namespace}/messages/v1/${String(start.seq).padStart(16, '0')}-${end.seq}-payload.jsonl.gz`,
      bodies,
    )
  acknowledgeChatBatch(db, last, speech, payloads)
  if (pendingChatSteps(db)) await setAlarmNoLaterThan(db, 'chat-archive', Date.now() + 1_000)
}

async function writeVerified(bucket: R2Bucket, path: string, rows: readonly unknown[]) {
  const jsonl = rows.map((row) => JSON.stringify(row) + '\n').join('')
  const stream = new Blob([jsonl]).stream().pipeThrough(new CompressionStream('gzip'))
  const bytes = await new Response(stream).arrayBuffer()
  const sha256 = await sha256Hex(new Uint8Array(bytes))
  await bucket.put(path, bytes, { sha256, httpMetadata: { contentType: 'application/gzip' } })
  const stored = await bucket.get(path)
  if (!stored || (await sha256Hex(new Uint8Array(await stored.arrayBuffer()))) !== sha256) {
    throw new Error('Chat archive verification failed')
  }
}
