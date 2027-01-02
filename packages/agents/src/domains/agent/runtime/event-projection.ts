import * as v from 'valibot'
import type { ConversationView, SubmissionId, TaskId, ToolSlot } from '@earendil-works/pi-durable'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import { isRecord } from '../../../shared/record.ts'
import type {
  AgentCompactionStatus,
  AgentNestedToolSlot,
  AgentToolSlot,
  SnapshotEvent,
} from '../../../protocol.ts'

export function isAssistantBlock(value: unknown): value is AssistantMessage['content'][number] {
  return isRecord(value) && typeof value['type'] === 'string'
}

type SnapshotGeneration = NonNullable<SnapshotEvent['generation']>

type Live = {
  run?: { taskId?: TaskId; inputs: readonly SubmissionId[] }
  generation?: SnapshotGeneration
  tools?: readonly ToolSlot[]
  nestedTools?: readonly AgentNestedToolSlot[]
  compactions?: readonly {
    taskId: TaskId
    trigger: AgentCompactionStatus['reason']
    blocking: boolean
    attempt: number
  }[]
  compactionFailure?: { taskId: TaskId; trigger: AgentCompactionStatus['reason']; error: string }
}

type Inbox = {
  items?: readonly { id: SubmissionId; mode: 'steer' | 'followUp' | 'write' }[]
}

const liveSchema = v.custom<Live>(isRecord)
const inboxSchema = v.custom<Inbox>(isRecord)
const usageSchema = v.custom<SnapshotEvent['usage']>(isRecord)
export function parts(view: ConversationView) {
  const live = v.parse(liveSchema, view.docs['pi.live'] ?? {})
  const inbox =
    view.docs['pi.inbox'] === undefined ? undefined : v.parse(inboxSchema, view.docs['pi.inbox'])
  const agent = view.docs['pi.agent']
  const usage = v.parse(usageSchema, view.docs['pi.usage'] ?? { models: {}, tools: {} })
  return { live, inbox, agent, usage }
}

export function queued(inbox: Inbox | undefined): SnapshotEvent['inbox'] {
  return (inbox?.items ?? []).map((item) => ({ id: item.id, mode: item.mode }))
}

function compactionsOf(live: Live): AgentCompactionStatus[] {
  return (live.compactions ?? []).map(({ taskId, trigger, blocking, attempt }) => ({
    taskId,
    reason: trigger,
    blocking,
    attempt,
  }))
}

export function toolSlot(slot: ToolSlot): AgentToolSlot {
  return {
    ...slot,
    status: slot.status === 'done' ? 'done' : slot.status === 'running' ? 'running' : 'pending',
    ...(slot.diagnostics === undefined
      ? {}
      : {
          diagnostics: slot.diagnostics.map(({ severity, message }) => ({ severity, message })),
        }),
  }
}

export type NestedSlot = AgentNestedToolSlot & { callId: string }

export function nestedSlot(slot: AgentNestedToolSlot): NestedSlot {
  return { ...slot, callId: `${slot.parentCallId}/${slot.taskId ?? '?'}` }
}

export function snapshotOf(view: ConversationView): SnapshotEvent {
  const { live, inbox, agent, usage } = parts(view)
  const generation = live.generation
  return {
    type: 'snapshot',
    entries: view.entries,
    ...(view.before === undefined ? {} : { before: view.before }),
    ...(live.run === undefined ? {} : { run: { inputs: live.run.inputs } }),
    ...(generation === undefined
      ? {}
      : {
          generation: {
            attempt: generation.attempt,
            ...(generation.message === undefined ? {} : { message: generation.message }),
            ...(generation.retry === undefined
              ? {}
              : { retry: { at: generation.retry.at, error: generation.retry.error } }),
            ...(generation.deferred === undefined ? {} : { deferred: generation.deferred }),
          },
        }),
    tools: (live.tools ?? []).map(toolSlot),
    nestedTools: (live.nestedTools ?? []).map(nestedSlot),
    compactions: compactionsOf(live),
    ...(live.compactionFailure === undefined
      ? {}
      : {
          compactionFailure: {
            taskId: live.compactionFailure.taskId,
            reason: live.compactionFailure.trigger,
            error: live.compactionFailure.error,
          },
        }),
    inbox: queued(inbox),
    agent: agent ?? {},
    usage,
  }
}
