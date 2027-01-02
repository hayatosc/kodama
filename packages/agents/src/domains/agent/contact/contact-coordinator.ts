import {
  BACKGROUND_CONTEXT,
  awaitWithContext,
  withAbortSignal,
} from '@earendil-works/chord/context'
import type { Harness, Submission } from '@earendil-works/pi-durable'
import { managementDb } from '../../registry/db.ts'
import { admitAgent, agentRow, discoverAgents, resolveAgentRef } from '../../registry/registry.ts'
import type { AgentEnv } from '../../../env.ts'
import { deadline } from '../../../shared/deadline.ts'
import { archivedEntryById } from '../../memory/archive/reader.ts'
import { memoryDb } from '../../memory/store/db.ts'
import type {
  AgentOrigin,
  AgentSettings,
  AgentStatus,
  SendMessageRequest,
} from '../../../protocol.ts'
import { CONTACT_WAIT_MS, type ContactAgent } from '../../capabilities/contact.ts'
import { parseAgentId } from '../../../protocol/validation/agents.ts'
import { parseInput } from '../../../protocol/validation/common.ts'
import { ExtensionIdSchema } from '../../../protocol/validation/extensions.ts'
import {
  acknowledgeReceipt,
  actionableContacts,
  contactReceipt,
  contactRequest,
  contactView,
  deferContact,
  listContacts,
  nextContactWake,
  reserveReceipt,
  retainContacts,
  retryContact,
  updateReceipt,
} from '../../object-storage/contacts.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import {
  approvedBinding,
  consumeMutationApproval,
  mutationResume,
} from '../approvals/permissions.ts'
import { setAlarm, setAlarmNoLaterThan } from '../runtime/alarms.ts'
import { assertAllowed, isRemovedStatus, STATUS_KEY } from '../runtime/guard.ts'
import type { Refusal } from '../runtime/guard.ts'
import { rearmScheduling } from '../scheduling/scheduling.ts'
import {
  boundedContactResult,
  collectContact,
  CONTACT_ALARM_BUDGET_MS,
  CONTACT_ATTEMPT_MS,
  MAX_CONTACT_FLIGHTS,
  reconcileContactReceipts,
  reserveToolContact,
  trackedKey,
  trackedSubmission,
} from './contact.ts'

export interface ContactCoordinatorDeps {
  env: AgentEnv
  storage: DurableObjectStorage
  agentId: () => string
  local: () => Promise<LocalDb>
  harness: () => Promise<Harness>
  serial: <T>(operation: () => Promise<T>) => Promise<T>
  refusal: Refusal
  toolSettings: () => Promise<AgentSettings | undefined>
  assertToolAllowed: () => void
  isPurging: () => boolean
  refuseAfterPurge: () => void
  admitMessage: (
    message: SendMessageRequest,
    origin: AgentOrigin | undefined,
    directMessage: 'public' | 'tracked',
  ) => Promise<Submission>
}

export function createContactCoordinator(deps: ContactCoordinatorDeps) {
  const flights = new Map<string, Promise<void>>()
  const receiving = new Map<Promise<number | undefined>, string>()
  const operations = new Set<Promise<void>>()

  async function checkContactAllowed(): Promise<void> {
    assertAllowed(deps.refusal)
    await admitAgent(managementDb(deps.env.MANAGEMENT_DB), deps.agentId(), 'chat')
    const settings = await deps.toolSettings()
    if (!settings?.tools.includes('contact_agent') || settings.toolPolicy?.contact_agent === 'deny')
      throw new Error('contact_disabled')
  }

  async function rearm(): Promise<void> {
    const local = await deps.local()
    retainContacts(local, Date.now())
    await setAlarm(deps.storage, 'contact', nextContactWake(local))
  }

  function collect(id: string): Promise<void> {
    if (deps.isPurging()) return Promise.reject(new Error('agent_purging'))
    const flight = flights.get(id)
    if (flight) {
      return (async () => {
        deferContact(await deps.local(), id, Date.now())
        await rearm()
        await flight
      })()
    }
    if (flights.size >= MAX_CONTACT_FLIGHTS) {
      return (async () => {
        deferContact(await deps.local(), id, Date.now())
        await rearm()
        throw new Error('contact_collection_busy')
      })()
    }
    const operation = (async () => {
      const local = await deps.local()
      deferContact(local, id, Date.now())
      await setAlarmNoLaterThan(deps.storage, 'contact', Date.now() + 60_000)
      try {
        await collectContact(local, deps.env, deps.agentId(), id, () =>
          rearmScheduling(local, deps.storage),
        )
      } finally {
        await rearm()
      }
    })().finally(() => {
      flights.delete(id)
      operations.delete(operation)
    })
    operations.add(operation)
    const observation = (async () => {
      using budget = deadline(CONTACT_ATTEMPT_MS)
      try {
        await awaitWithContext(operation, withAbortSignal(budget.signal, BACKGROUND_CONTEXT))
      } catch (error) {
        if (budget.signal.aborted) {
          retryContact(await deps.local(), id, Date.now())
          await rearm()
        }
        throw error
      }
    })()
    flights.set(id, observation)
    return observation
  }

  async function contactSender(senderAgentId: string) {
    parseAgentId(senderAgentId)
    if (isRemovedStatus(deps.storage.kv.get<AgentStatus>(STATUS_KEY)))
      throw new Error('contact_receiver_removed')
    const row = await agentRow(managementDb(deps.env.MANAGEMENT_DB), senderAgentId)
    if (row.kind !== 'working' || senderAgentId === deps.agentId())
      throw new Error('contact_sender_invalid')
    return deps.env.AGENTS.getByName(row.objectName)
  }

  async function delivery(contactId: string, receiverAgentId: string, admission = false) {
    parseInput(ExtensionIdSchema, contactId)
    parseAgentId(receiverAgentId)
    const row = contactRequest(await deps.local(), contactId)
    if (!row || row.targetAgentId !== receiverAgentId) throw new Error('contact_not_authorized')
    if (admission) {
      if (row.settledAt !== null) throw new Error('contact_already_settled')
      await checkContactAllowed()
    }
    return {
      requestId: row.requestId,
      content: row.content,
      hop: row.hop,
      scheduledHop: row.scheduledHop ?? null,
    }
  }

  function deliveryOrigin(
    senderAgentId: string,
    { hop, scheduledHop }: Awaited<ReturnType<typeof delivery>>,
  ): AgentOrigin {
    return { senderAgentId, hop, scheduledHop }
  }

  async function verifiedLegacyReceipt(
    senderAgentId: string,
    payload: Awaited<ReturnType<typeof delivery>>,
    submissionId: number,
  ): Promise<boolean> {
    const status = await trackedSubmission(
      await deps.harness(),
      deliveryOrigin(senderAgentId, payload),
      payload.requestId,
      payload.content,
      (id) => archivedEntryById(memoryDb(deps.env.MEMORY_DB), deps.env.ARCHIVE, deps.agentId(), id),
    )
    return status !== undefined && status !== 'unknown' && status.id === submissionId
  }

  async function acceptTrackedInner(
    senderAgentId: string,
    contactId: string,
  ): Promise<number | undefined> {
    parseInput(ExtensionIdSchema, contactId)
    const sender = await contactSender(senderAgentId)
    using payload = await sender.contactDelivery(contactId, deps.agentId())
    const local = await deps.local()
    const harness = await deps.harness()
    deps.refuseAfterPurge()
    await setAlarmNoLaterThan(deps.storage, 'contact', Date.now() + 60_000)
    const receipt =
      contactReceipt(local, senderAgentId, payload.requestId) ??
      reserveReceipt(local, senderAgentId, trackedKey(payload.requestId), Date.now())
    if (receipt.settledAt !== null) {
      if (
        !receipt.submissionId ||
        (receipt.requestId === payload.requestId &&
          !(await verifiedLegacyReceipt(senderAgentId, payload, receipt.submissionId)))
      )
        return undefined
      return receipt.submissionId
    }
    const proof = {
      ...deliveryOrigin(senderAgentId, payload),
      requestId: receipt.requestId,
      content: payload.content,
    }
    const existing = await trackedSubmission(harness, proof, receipt.requestId, payload.content)
    if (existing) {
      await reconcileContactReceipts(local, harness, proof)
      return existing === 'unknown' ? undefined : existing.id
    }
    try {
      using checked = await sender.contactDelivery(contactId, deps.agentId(), true)
      deps.refuseAfterPurge()
      await admitAgent(managementDb(deps.env.MANAGEMENT_DB), deps.agentId(), 'chat')
      assertAllowed(deps.refusal)
      const { id: submissionId } = await deps.admitMessage(
        { requestId: trackedKey(checked.requestId), content: checked.content },
        deliveryOrigin(senderAgentId, checked),
        'tracked',
      )
      updateReceipt(local, receipt, submissionId)
      await reconcileContactReceipts(local, harness)
      return submissionId
    } catch (error) {
      const accepted = await trackedSubmission(harness, proof, receipt.requestId, payload.content)
      if (accepted) {
        await reconcileContactReceipts(local, harness, proof)
        return accepted === 'unknown' ? undefined : accepted.id
      }
      if (
        error instanceof Error &&
        /^(contact_disabled|agent_restricted|agent_unavailable:|credential_unavailable:|storage_maintenance:)/.test(
          error.message,
        )
      ) {
        const reason = error.message.startsWith('storage_maintenance:')
          ? 'storage_maintenance'
          : error.message.startsWith('credential_')
            ? 'credential_unavailable'
            : error.message.startsWith('agent_unavailable:')
              ? 'admission_refused:paused_or_unavailable'
              : 'contact_disabled_or_restricted'
        updateReceipt(local, receipt, 0, boundedContactResult('failed', reason))
        return undefined
      }
      throw error
    }
  }

  async function acceptTracked(
    senderAgentId: string,
    contactId: string,
  ): Promise<number | undefined> {
    deps.refuseAfterPurge()
    const active = acceptTrackedInner(senderAgentId, contactId)
    receiving.set(active, senderAgentId)
    try {
      return await active
    } finally {
      receiving.delete(active)
    }
  }

  async function trackedResult(senderAgentId: string, contactId: string) {
    const sender = await contactSender(senderAgentId)
    using payload = await sender.contactDelivery(contactId, deps.agentId())
    const local = await deps.local()
    const proof = {
      ...deliveryOrigin(senderAgentId, payload),
      requestId: payload.requestId,
      content: payload.content,
    }
    const legacy = contactReceipt(local, senderAgentId, payload.requestId)
    if (
      legacy &&
      legacy.settledAt === null &&
      legacy.submissionId !== 0 &&
      !(await trackedSubmission(await deps.harness(), proof, payload.requestId, payload.content))
    ) {
      await acceptTracked(senderAgentId, contactId)
    }
    await reconcileContactReceipts(local, await deps.harness(), proof)
    const receipt =
      contactReceipt(local, senderAgentId, trackedKey(payload.requestId)) ??
      contactReceipt(local, senderAgentId, payload.requestId)
    if (!receipt) return undefined
    const expired = receipt.expiresAt !== null && receipt.expiresAt <= Date.now()
    if (
      receipt.requestId === payload.requestId &&
      receipt.settledAt !== null &&
      (receipt.submissionId !== 0 || receipt.result?.outcome === 'succeeded') &&
      !(await verifiedLegacyReceipt(senderAgentId, payload, receipt.submissionId))
    ) {
      return {
        submissionId: 0,
        result: boundedContactResult('failed', 'legacy_receipt_unverifiable'),
        expired,
      }
    }
    return { submissionId: receipt.submissionId, result: receipt.result, expired }
  }

  async function completion(contactId: string, receiverAgentId: string): Promise<boolean> {
    await delivery(contactId, receiverAgentId)
    const row = contactRequest(await deps.local(), contactId)
    return row !== undefined && row.settledAt !== null
  }

  async function acknowledgeTracked(senderAgentId: string, contactId: string): Promise<void> {
    const sender = await contactSender(senderAgentId)
    using payload = await sender.contactDelivery(contactId, deps.agentId())
    if (!(await sender.contactCompletion(contactId, deps.agentId())))
      throw new Error('contact_completion_not_committed')
    const local = await deps.local()
    const receipt =
      contactReceipt(local, senderAgentId, trackedKey(payload.requestId)) ??
      contactReceipt(local, senderAgentId, payload.requestId)
    if (!receipt || receipt.settledAt === null) throw new Error('contact_receipt_not_settled')
    acknowledgeReceipt(local, receipt, Date.now())
    await rearm()
  }

  const handleToolCall: ContactAgent = async (call, api, invocation) => {
    const local = await deps.local()
    deps.assertToolAllowed()
    if (call.operation === 'discover')
      return JSON.stringify(await discoverAgents(managementDb(deps.env.MANAGEMENT_DB), call))
    if (call.operation === 'list') return JSON.stringify(listContacts(local, call.cursor))
    if (call.operation === 'status' || call.operation === 'result') {
      const row = contactRequest(local, parseInput(ExtensionIdSchema, call.contact_id))
      return JSON.stringify(
        row ? contactView(row, call.operation === 'result') : { status: 'not_found' },
      )
    }
    if (call.operation !== 'send') throw new Error('contact_operation_invalid')
    const row = await deps.serial(async () => {
      await checkContactAllowed()
      const target = await resolveAgentRef(managementDb(deps.env.MANAGEMENT_DB), call.target)
      const approvedTarget = approvedBinding(api)
      if (approvedTarget !== undefined && approvedTarget !== target.agentId)
        throw new Error('contact_target_changed')
      if (target.agentId === deps.agentId()) throw new TypeError('Cannot contact this agent itself')
      await admitAgent(managementDb(deps.env.MANAGEMENT_DB), target.agentId, 'chat')
      await setAlarmNoLaterThan(deps.storage, 'contact', Date.now() + 60_000)
      const reserved = await reserveToolContact(
        local,
        await deps.harness(),
        deps.agentId(),
        target.agentId,
        call.target,
        call.message,
        api,
        invocation,
        () => assertAllowed(deps.refusal),
        () => consumeMutationApproval(api),
        mutationResume(api),
      )
      await rearm()
      return reserved
    })
    const waitBudget = new AbortController()
    const timer = setTimeout(() => waitBudget.abort(), CONTACT_WAIT_MS)
    const waiting = withAbortSignal(waitBudget.signal, invocation)
    try {
      while (true) {
        await awaitWithContext(collect(row.id), waiting)
        const current = contactRequest(local, row.id)
        if (current?.settledAt !== null && current !== undefined)
          return JSON.stringify(contactView(current, true))
        let pause: ReturnType<typeof setTimeout> | undefined
        try {
          await awaitWithContext(
            new Promise<void>((resolve) => {
              pause = setTimeout(resolve, 250)
            }),
            waiting,
          )
        } finally {
          clearTimeout(pause)
        }
      }
    } catch {
      invocation.abortSignal?.throwIfAborted()
      const current = contactRequest(local, row.id)
      return JSON.stringify(
        current ? contactView(current, true) : { contactId: row.id, status: 'pending' },
      )
    } finally {
      clearTimeout(timer)
    }
  }

  async function onAlarm(): Promise<void> {
    using budget = deadline(CONTACT_ALARM_BUDGET_MS)
    const observing = withAbortSignal(budget.signal, BACKGROUND_CONTEXT)
    try {
      for (const row of actionableContacts(await deps.local(), Date.now(), 10)) {
        if (budget.signal.aborted) break
        try {
          await awaitWithContext(collect(row.id), observing)
        } catch {
          if (budget.signal.aborted) break
        }
      }
    } finally {
      await rearm()
    }
  }

  return {
    handleToolCall,
    rearm,
    collect,
    onAlarm,
    delivery,
    acceptTracked,
    trackedResult,
    completion,
    acknowledgeTracked,
    isReceivingFrom: (sender: string) => [...receiving.values()].includes(sender),
    receivingCount: () => receiving.size,
    pendingOperations: (): Promise<unknown>[] => [...operations, ...receiving.keys()],
  }
}
