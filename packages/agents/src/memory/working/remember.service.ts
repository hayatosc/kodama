import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Harness, JsonObject } from '@earendil-works/pi-durable'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { sha256Hex } from '../../lib/hash.ts'
import { claimRememberTurn, rememberClaimEntry } from '../../agent/local-db/memory.repository.ts'
import type { JobStatus } from '../jobs.ts'
import { MEMORY_AGENT_NAME, parseMemoryJob } from '../jobs.ts'
import type { WorkingMemoryDeps } from './deps.ts'

export const REMEMBER_LIMIT_PER_TURN = 3

export async function requestRemember(
  deps: WorkingMemoryDeps,
  taskId: string,
  content: string,
  resolveAnchor: () => Promise<number>,
): Promise<JobStatus> {
  const local = await deps.local()
  const entry = rememberClaimEntry(local, taskId) ?? (await resolveAnchor())
  const enqueue = async () => {
    deps.checkToolCall?.()
    const job = parseMemoryJob({
      kind: 'remember',
      sourceAgentId: deps.agentId(),
      content: content.trim(),
      sourceEntries: { from: entry, to: entry },
    })
    const anchor = claimRememberTurn(local, taskId, entry, REMEMBER_LIMIT_PER_TURN)
    if (anchor === undefined) {
      throw new Error(`Not saved: at most ${REMEMBER_LIMIT_PER_TURN} memories per turn`)
    }
    return deps.env.AGENTS.getByName(MEMORY_AGENT_NAME).enqueue({
      ...job,
      sourceEntries: { from: anchor, to: anchor },
    })
  }
  return deps.serialize ? deps.serialize(enqueue) : enqueue()
}

/**
 * Memories are ordered by the entry they rest on, so a workspace message gets one in the direct
 * conversation. It has no model message and does not change what the model sees there.
 */
async function workspaceAnchor(harness: Harness, requestId: string, data: JsonObject) {
  const conversation = await harness.conversation(ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT)
  if (!conversation) throw new Error('Not saved: no conversation to attribute it to')
  await conversation.submit(
    { type: 'write', requestId, entry: { kind: 'kodama.workspace-memory', data } },
    BACKGROUND_CONTEXT,
  )
  const written = await harness.commit(
    (tx) => tx.submissionByRequest(ROOT_CONVERSATION_ID, requestId),
    BACKGROUND_CONTEXT,
  )
  if (written?.entry === undefined) throw new Error('Not saved: no message to attribute it to')
  return written.entry
}

export async function rememberFromWorkspace(
  deps: WorkingMemoryDeps,
  harness: Harness,
  source: { workspaceId: string; messageId: string },
  content: string,
): Promise<JobStatus> {
  deps.checkToolCall?.()
  const task = `workspace:${source.messageId}`
  return requestRemember(deps, `${task}:${await sha256Hex(content.trim())}`, content, () =>
    workspaceAnchor(harness, `${task}:memory`, source),
  )
}
