import { createCodeExecutor } from '../tools/code/execute.ts'
import { artifactReadResult } from '../tools/artifacts.ts'
import {
  cleanupArtifacts,
  deleteArtifact,
  downloadArtifact,
  readArtifacts,
  rearmArtifacts,
  uploadArtifact,
} from './artifacts.service.ts'
import type { ArtifactUpload } from '../contracts.ts'
import { createWebState, executeWeb } from '../tools/web/execute.ts'
import { reconcileOwnerUrls, submitOwnerInput } from './owner-urls.service.ts'
import type { MemoryJob } from '../memory/jobs.ts'
import { applyOperation } from '../memory/store/records.service.ts'
import { invalidateRequiredOverride } from '../memory/store/maintenance.service.ts'
import type { RequiredOverride } from '../memory/store/maintenance.service.ts'
import type { Operation } from '../memory/store/records.service.ts'
import type { OperationContext } from '../memory/store/statements.repository.ts'
import { safeFailure } from '../lib/errors.ts'
import { deadline, settledWithin } from '../lib/deadline.ts'
import { DurableObject } from 'cloudflare:workers'
import {
  BACKGROUND_CONTEXT,
  awaitWithContext,
  withAbortSignal,
} from '@earendil-works/chord/context'
import { createRegistry, defineExtension, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import {
  createMcpCall,
  mcpApprovalBinding,
  mcpExtension,
} from '../mcp/invocation/execution.service.ts'
import { interruptMcpCalls } from '../mcp/invocation/calls.service.ts'
import type {
  AgentChange,
  Harness,
  HarnessOptions,
  Submission,
  SubmissionDraft,
  TaskId,
} from '@earendil-works/pi-durable'
import {
  dispatchAlarms,
  setAlarm,
  setAlarmNoLaterThan,
  armRecovery,
  refreshRecovery,
} from './runtime/alarms.ts'
import type { AlarmPurpose } from './runtime/alarms.ts'
import {
  agentChange,
  defaultAgentConfig,
  initializeAgentConfig,
  parseSettings,
  readSharedSpaces,
  readConfig,
} from '../control-plane/config.ts'
import { managementDb } from '../control-plane/db.ts'
import { CALLING_STATUSES } from '../control-plane/lifecycle-rules.ts'
import type { HeldStatus } from '../control-plane/lifecycle-rules.ts'
import { findAgentByObjectName } from '../control-plane/registry.repository.ts'
import {
  admitAgent,
  agentRow,
  agentRowByObjectName,
  discoverAgents,
  resolveAgentRef,
} from '../control-plane/registry.service.ts'
import { interruptUsage, usageSince, acknowledgeUsage } from './local-db/usage.repository.ts'
import type { UsagePage } from './local-db/usage.repository.ts'
import type { UsageAttribution } from './local-db/usage.repository.ts'
import { usageModels, USAGE_CONTEXT_KEY } from './runtime/usage.ts'
import { reportApplied } from '../control-plane/versions.service.ts'
import {
  applyOrHold,
  applyPending,
  appliedSettings,
  toolSettings,
  appliedVersion,
  CONFIG_VERSION_KEY,
  pullIfBehind,
} from './runtime/config-apply.ts'
import type { ApplyDeps, PushedConfig } from './runtime/config-apply.ts'
import {
  anyRefusal,
  assertAllowed,
  guardedModels,
  isRemovedStatus,
  STATUS_KEY,
  statusRefusal,
  toolGuardExtension,
} from './runtime/restrictions.ts'
import type { Refusal } from './runtime/restrictions.ts'
import { prepareAlwaysLoaded } from '../memory/working/always-loaded.service.ts'
import { devClockNowMs, devExtractIdleDelayMs, openaiBaseUrl, type AgentEnv } from '../env.ts'
import { serialQueue } from '../lib/serial.ts'
import { sendEvents, subscribeEvents } from './runtime/events.ts'
import { exclusiveSection, isIdle, openHarness } from './runtime/harness.ts'
import { createMcpRegistrationCall } from '../mcp/registration/chat-input.ts'
import { checkAgentFromChat, createAgentFromChat } from './create-agent.service.ts'
import { createAgentOptions } from './config.ts'
import {
  contactOrigin,
  MAX_CONTACT_HOPS,
  reserveToolContact,
  reconcileContactReceipts,
  retireOrphanReceipts,
  peerMessage,
  trackedKey,
  trackedSubmission,
  collectContact,
  boundedContactResult,
  CONTACT_ATTEMPT_MS,
  CONTACT_ALARM_BUDGET_MS,
  MAX_CONTACT_FLIGHTS,
  PURGE_CONTACT_WAIT_MS,
} from './contact/contact.service.ts'
import { CONTACT_WAIT_MS } from '../tools/contact.ts'
import {
  actionableContacts,
  contactRequest,
  contactReceipt,
  reserveReceipt,
  pendingContactReceipts,
  updateReceipt,
  acknowledgeReceipt,
  contactView,
  listContacts,
  nextContactWake,
  retainContacts,
  deferContact,
  retryContact,
} from './local-db/contacts.repository.ts'
import type { AgentOrigin } from '../protocol.ts'
import { memoryDb } from '../memory/store/db.ts'
import { archivedEntryById } from '../memory/archive/reader.ts'
import type { PruneDeps, PruneOutcome } from '../memory/prune/prune.ts'
import { MEMORY_AGENT_NAME } from '../memory/jobs.ts'
import type { DeclinedJobs, JobStatus } from '../memory/jobs.ts'
import { createWorkingMemoryExtension } from './memory-extension.ts'
import type { WorkingMemoryDeps } from '../memory/working/deps.ts'
import { createAgentModels } from '../control-plane/models.ts'
import { agentCredentialStore } from '../credentials/runtime.service.ts'
import type {
  AgentConfig,
  AgentSettings,
  AgentSnapshot,
  AgentStatus,
  DeferredCallView,
  InboxEventSource,
  IngestEventRequest,
  IngestEventResponse,
  NotificationPage,
  NotificationQuery,
  NotificationRead,
  ApplyResult,
  ResolveDeferredCallRequest,
  ResolveDeferredCallResponse,
  ScheduledTaskPage,
  ScheduledTaskQuery,
  SendMessageRequest,
  SendMessageResponse,
  SubmissionStatus,
} from '../protocol.ts'
import { openLocalDb } from './local-db/local.ts'
import {
  mcpCatalogNotices,
  mcpCredentialNotice,
} from '../mcp/registration/notifications.service.ts'
import { mcpRegistrationNotice } from '../mcp/registration/chat.service.ts'
import { listNotifications, readNotification, recordNotification } from './notifications.service.ts'
import type { LocalDb } from './local-db/local.ts'
import {
  parseAgentId,
  ExtensionIdSchema,
  parseIngestEvent,
  parseInput,
  parseMessage,
  parseRequestId,
  parseResolveDeferredCall,
  VersionSchema,
  NotificationQuerySchema,
  NotificationReadSchema,
  ScheduledTaskQuerySchema,
  ExtensionPageSchema,
} from '../validation.ts'
import { latestEntryId, readEntries } from '../memory/transcript.ts'
import type { EntryPage } from '../memory/transcript.ts'
import type { ConfigStore } from '../control-plane/config.ts'
import { pruneSlice, refuseWhenFull, schedulePruneIfNeeded } from './runtime/pruning.ts'
import {
  EXTRACT_IDLE_DELAY_MS,
  extracts,
  markActivity,
  createMemoryRefresh,
  runExtraction,
  scheduleExtraction,
} from './memory.service.ts'
import { snapshotOf, submissionOf, attentionOf } from './runtime/views.ts'
import { currentRunProvenance } from './runtime/inputs.ts'
import {
  chatDiagnostics,
  chatDiagnosticsExtension,
  recordSettledChats,
} from './runtime/diagnostics.ts'
import { archiveChatBatch, chatRecorder, scheduleChatArchive } from './runtime/chat-archive.ts'

import { processOutbox, rearmOutbox, sendAgentOutbox } from './outbox.service.ts'
import { armInbox, busyForNewSessionError, dispatchInbox, rearmInbox } from './inbox.service.ts'
import type { AdmitOptions } from './inbox.service.ts'
import {
  enqueueInboxEvent,
  enqueueInboxEventInTx,
  inboxEventByRequest,
  inboxReceiptKey,
  pendingInboxEvents,
} from './local-db/inbox.repository.ts'
import {
  decideDeferredCallInTx,
  getDeferredCall,
  invalidateMcpDeferredCalls,
  listDeferredCalls,
  deferredCallView,
  pendingApprovalPage,
} from './local-db/deferred.repository.ts'
import {
  approvedAgentPermissions,
  approvedBinding,
  consumeMutationApproval,
  mutationResume,
  type PermissionDeps,
  assertExecutionPermission,
  currentToolTrace,
} from './permissions.service.ts'
import {
  armScheduling,
  dispatchSchedules,
  mutateSchedule,
  readSchedules,
  rearmScheduling,
  reconcileSchedules,
} from './scheduling/scheduling.service.ts'
import {
  deferOccurrence,
  listReservations,
  pendingOccurrences,
} from './local-db/scheduled-tasks.repository.ts'

const context = BACKGROUND_CONTEXT

export class Agent extends DurableObject<AgentEnv> {
  readonly #local: Promise<LocalDb>
  #harness: Promise<Harness>
  readonly #serial = serialQueue()
  readonly #statusSerial = serialQueue()
  readonly #watching = new Set<TaskId>()
  #admissions = 0
  #pruning: Promise<PruneOutcome> | undefined
  #archivingChat: Promise<void> | undefined
  readonly #recordChat = chatRecorder(this.ctx.storage, this.env)
  #scheduling: Promise<void> | undefined
  #inboxDispatch: Promise<void> | undefined
  readonly #contactFlights = new Map<string, Promise<void>>()
  readonly #receiving = new Map<Promise<number | undefined>, string>()
  readonly #contactOperations = new Set<Promise<void>>()
  #purging = false
  #memoryChanged = false
  readonly #refusal: Refusal
  readonly #credentials: ReturnType<typeof agentCredentialStore>
  readonly #refreshMemory = createMemoryRefresh(this.ctx.storage)
  readonly #web = createWebState()
  readonly #registry = createRegistry()
  #mcpExtension = defineExtension({ name: 'kodama-mcp' })
  readonly #mcpCall: ReturnType<typeof createMcpCall>
  readonly #executeCode: ReturnType<typeof createCodeExecutor>

  constructor(ctx: DurableObjectState, env: AgentEnv) {
    super(ctx, env)
    this.#executeCode = createCodeExecutor(env.CODE_LOADER, this.#agentId(), {
      read: (id) => this.downloadArtifact(id),
      write: (file) => this.uploadArtifact(file),
      remove: (id) => this.deleteArtifact(id),
    })
    this.#refusal = anyRefusal(statusRefusal(ctx.storage))
    this.#credentials = agentCredentialStore(env, () => this.#agentId())
    this.#local = openLocalDb(ctx.storage)
    this.#mcpCall = createMcpCall(
      managementDb(env.MANAGEMENT_DB),
      env.CREDENTIAL_KEK_V1,
      this.#agentId(),
      this.#local,
      () => this.#harness,
      () => this.#toolSettings(),
      this.#refusal,
    )
    this.#harness = ctx.blockConcurrencyWhile(async () => {
      await this.#local
      await this.#refuseIfPurged()
      this.#mcpExtension = await mcpExtension(
        managementDb(this.env.MANAGEMENT_DB),
        await appliedSettings(this.ctx.storage),
        this.#mcpCall,
        this.#permissions(),
      )
      const harness = await this.#openLocal()
      await this.#prepareOpen(harness)
      await this.#refreshRecovery(harness)
      return harness
    })
  }

  async #refuseIfPurged(): Promise<void> {
    const row = await findAgentByObjectName(managementDb(this.env.MANAGEMENT_DB), this.#agentId())
    if (row === undefined || (row.status !== 'deleted' && row.purgeState !== 'done')) return
    this.#purging = true
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
    throw new Error(`agent_unavailable: ${row.agentId} is purged`)
  }

  async #openLocal(): Promise<Harness> {
    const local = await this.#local
    interruptUsage(local)
    interruptMcpCalls(local)
    const options = this.harnessOptions()
    const models = guardedModels(
      usageModels(
        options.models,
        local,
        async () => {
          const active = this.ctx.storage.kv.get<UsageAttribution>(USAGE_CONTEXT_KEY)
          if (active?.jobId) return active
          const provenance = await currentRunProvenance(await this.#harness, context)
          if (
            provenance &&
            provenance.entries.some((entry) =>
              [
                'pi.user',
                'kodama.operator-message',
                'kodama.agent-message',
                'kodama.scheduled-message',
                'kodama.event-message',
                'kodama.mcp-notice',
              ].includes(entry.kind),
            )
          ) {
            const inputs = provenance.entries
            const owner = inputs.some(
              (entry) => entry.kind === 'pi.user' || entry.kind === 'kodama.operator-message',
            )
            const peer = inputs.some(
              ({ kind, data }) =>
                kind === 'kodama.agent-message' ||
                (kind === 'kodama.event-message' &&
                  typeof data === 'object' &&
                  data !== null &&
                  'source' in data &&
                  data.source === 'peer'),
            )
            return {
              chargedAgentId: this.#agentId(),
              actorKind: owner ? 'user' : peer ? 'agent' : 'system',
              submissionIds: provenance.submissionIds,
            }
          }
          if (active) return active
          const agent = await agentRowByObjectName(
            managementDb(this.env.MANAGEMENT_DB),
            this.#agentId(),
          )
          if (!agent) throw new Error('Agent is not registered')
          return { chargedAgentId: agent.agentId, actorKind: 'system' }
        },
        this.#credentials.scoped,
        () => {
          this.ctx.abort('Agent usage storage failed')
          throw new Error('Agent usage storage failed')
        },
        openaiBaseUrl(this.env),
        this.#recordChat,
      ),
      this.#refusal,
    )
    return openHarness(this.ctx, { ...options, models }, async (harness) => {
      await harness.root(context)
      await reconcileOwnerUrls(local, harness)
      await initializeAgentConfig(
        harness,
        this.defaultConfig(),
        await appliedSettings(this.ctx.storage),
      )
    })
  }

  async #prepareOpen(harness: Harness): Promise<void> {
    try {
      await pullIfBehind(this.#applyDeps(harness), {
        db: managementDb(this.env.MANAGEMENT_DB),
        objectName: this.#agentId(),
        parse: (value) => parseSettings(createAgentModels(), value),
      })
    } catch (error) {
      console.error('Catching up with the registry failed', safeFailure(error))
    }
    await this.prepare(harness)
  }

  protected refusal(): Refusal {
    return this.#refusal
  }

  protected credentialStore() {
    return this.#credentials.store
  }

  async invalidateCredentials(): Promise<void> {
    this.#credentials.invalidate()
  }

  protected configChange(settings: AgentSettings): AgentChange {
    return agentChange(settings)
  }

  protected async prepareMemory(settings: AgentSettings): Promise<(() => void) | void> {
    return prepareAlwaysLoaded({
      ...this.#workingMemory(),
      sharedSpaces: async () => [...settings.sharedSpaces],
    })
  }

  #applyDeps(harness: Harness): ApplyDeps {
    return {
      storage: this.ctx.storage,
      harness,
      change: (settings) => this.configChange(settings),
      prepareSettings: async (settings) => {
        const extension = await mcpExtension(
          managementDb(this.env.MANAGEMENT_DB),
          settings,
          this.#mcpCall,
          this.#permissions(),
        )
        const saveMemory = await this.prepareMemory(settings)
        const previous = this.#mcpExtension
        return {
          install: () => {
            saveMemory?.()
            this.#mcpExtension = extension
            this.#registry.install(extension)
          },
          rollback: () => {
            this.#mcpExtension = previous
            this.#registry.install(previous)
          },
        }
      },
      invalidateApprovals: async (settings) => {
        const activeMcp = new Map(
          (settings.mcp ?? [])
            .filter((tool) => settings.tools.includes(tool.modelName))
            .map((tool) => [tool.modelName, mcpApprovalBinding(tool)]),
        )
        invalidateMcpDeferredCalls(await this.#local, activeMcp, devClockNowMs(this.env))
      },
      report: async (agentId, version) => {
        await reportApplied(managementDb(this.env.MANAGEMENT_DB), agentId, version)
      },
    }
  }

  async #toolSettings(): Promise<AgentSettings | undefined> {
    const settings = toolSettings(this.ctx.storage)
    assertExecutionPermission(settings)
    return settings
  }

  #assertToolAllowed(): void {
    assertAllowed(this.#refusal)
    assertExecutionPermission(toolSettings(this.ctx.storage))
  }

  #permissions(): PermissionDeps {
    return {
      local: () => this.#local,
      serialize: (operation) => this.#serial(operation),
      settings: async () => toolSettings(this.ctx.storage),
      now: () => devClockNowMs(this.env),
      recordChat: this.#recordChat,
      provenance: async (invocation) => currentRunProvenance(await this.#harness, invocation),
      archivedEntry: (id) =>
        archivedEntryById(memoryDb(this.env.MEMORY_DB), this.env.ARCHIVE, this.#agentId(), id),
      configVersion: () => this.ctx.storage.kv.get<number>(CONFIG_VERSION_KEY) ?? 0,
      onDeferred: async () => rearmScheduling(await this.#local, this.ctx.storage),
      precheck: async (toolName, args, api) => {
        if (
          toolName === 'contact_agent' &&
          typeof args === 'object' &&
          args !== null &&
          'target' in args &&
          typeof args.target === 'string'
        ) {
          const target = await resolveAgentRef(managementDb(this.env.MANAGEMENT_DB), args.target)
          return { binding: target.agentId, detail: `Contact agent ${target.agentId}` }
        }
        if (toolName !== 'create_agent') return undefined
        const applied = await this.#toolSettings()
        if (!applied) return undefined
        return checkAgentFromChat(this.env, this.#agentId(), applied, args, String(api.taskId))
      },
    }
  }

  protected harness(): Promise<Harness> {
    return this.#harness
  }

  protected local(): Promise<LocalDb> {
    return this.#local
  }

  protected harnessOptions(): HarnessOptions {
    const permissions = this.#permissions()
    return createAgentOptions(
      this.env,
      [
        this.#mcpExtension,
        chatDiagnosticsExtension(this.#recordChat, () => this.#harness),
        createWorkingMemoryExtension(this.#workingMemory(), () => this.#harness, permissions),
        toolGuardExtension(this.#refusal, () => this.#toolSettings(), 'working'),
      ],
      this.#refusal,
      this.credentialStore(),
      async (call, api, invocation) => {
        const local = await this.#local
        this.#assertToolAllowed()
        if (call.operation === 'discover')
          return JSON.stringify(await discoverAgents(managementDb(this.env.MANAGEMENT_DB), call))
        if (call.operation === 'list') return JSON.stringify(listContacts(local, call.cursor))
        if (call.operation === 'status' || call.operation === 'result') {
          const row = contactRequest(local, parseInput(ExtensionIdSchema, call.contact_id))
          return JSON.stringify(
            row ? contactView(row, call.operation === 'result') : { status: 'not_found' },
          )
        }
        if (call.operation !== 'send') throw new Error('contact_operation_invalid')
        const row = await this.#serial(async () => {
          await this.#checkContactAllowed()
          const target = await resolveAgentRef(managementDb(this.env.MANAGEMENT_DB), call.target)
          const approvedTarget = approvedBinding(api)
          if (approvedTarget !== undefined && approvedTarget !== target.agentId)
            throw new Error('contact_target_changed')
          if (target.agentId === this.#agentId())
            throw new TypeError('Cannot contact this agent itself')
          await admitAgent(managementDb(this.env.MANAGEMENT_DB), target.agentId, 'chat')
          await setAlarmNoLaterThan(this.ctx.storage, 'contact', Date.now() + 60_000)
          const reserved = await reserveToolContact(
            local,
            await this.#harness,
            this.#agentId(),
            target.agentId,
            call.target,
            call.message,
            api,
            invocation,
            () => assertAllowed(this.#refusal),
            () => consumeMutationApproval(api),
            mutationResume(api),
          )
          await this.#rearmContacts()
          return reserved
        })
        const deadline = new AbortController()
        const timer = setTimeout(() => deadline.abort(), CONTACT_WAIT_MS)
        const waiting = withAbortSignal(deadline.signal, invocation)
        try {
          while (true) {
            await awaitWithContext(this.#collectContact(row.id), waiting)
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
      },
      async (tool, argument, context, maximum) =>
        executeWeb(
          await this.#local,
          this.#web,
          await this.#harness,
          () => this.#toolSettings(),
          this.#credentials.scoped,
          this.#serial,
          this.#refusal,
          tool,
          argument,
          context,
          maximum,
          { agentId: this.#agentId(), recordChat: this.#recordChat, ...currentToolTrace() },
        ),
      (call, api, invocation) =>
        this.#serial(async () => {
          assertAllowed(this.#refusal)
          const settings = await this.#toolSettings()
          const tool =
            call.operation === 'create'
              ? 'schedule_task'
              : call.operation === 'cancel'
                ? 'cancel_scheduled_task'
                : call.operation === 'update'
                  ? 'update_scheduled_task'
                  : 'list_scheduled_tasks'
          if (!settings?.tools.includes(tool) || settings.toolPolicy?.[tool] === 'deny')
            throw new Error('schedule_disabled')
          const local = await this.#local
          if (call.operation === 'list') return JSON.stringify(readSchedules(local, call))
          await armScheduling(this.ctx.storage)
          const result = await mutateSchedule(
            local,
            await this.#harness,
            call,
            api,
            invocation,
            () => assertAllowed(this.#refusal),
            () => consumeMutationApproval(api),
            mutationResume(api),
          )
          await rearmScheduling(local, this.ctx.storage)
          return JSON.stringify(result)
        }),
      (input, context) =>
        this.#executeCode(
          input,
          () =>
            this.#serial(async () => {
              assertAllowed(this.#refusal)
              const settings = await this.#toolSettings()
              if (
                !settings?.tools.includes('execute_code') ||
                settings.toolPolicy?.execute_code === 'deny'
              )
                throw new Error('code_disabled')
            }),
          context.abortSignal,
        ),
      async (call) => {
        await this.#harness
        return this.#serial(async () => {
          assertAllowed(this.#refusal)
          const name = {
            create: 'create_artifact',
            read: 'read_artifact',
            list: 'list_artifacts',
            delete: 'delete_artifact',
          }[call.operation]
          const settings = await this.#toolSettings()
          if (!settings?.tools.includes(name) || settings.toolPolicy?.[name] === 'deny')
            throw new Error('artifacts_disabled')
          const local = await this.#local
          if (call.operation === 'create')
            return JSON.stringify(
              await uploadArtifact(local, this.env.ARCHIVE, this.#agentId(), call.upload, (at) =>
                this.#artifactWake(at),
              ),
            )
          if (call.operation === 'read')
            return artifactReadResult(
              await downloadArtifact(local, this.env.ARCHIVE, this.#agentId(), call.artifactId),
            )
          if (call.operation === 'list') {
            const { operation: _operation, ...page } = call
            return JSON.stringify(readArtifacts(local, page))
          }
          await deleteArtifact(local, this.env.ARCHIVE, this.#agentId(), call.artifactId, (at) =>
            this.#artifactWake(at),
          )
          return JSON.stringify({ deleted: true })
        })
      },
      this.#registry,
      createMcpRegistrationCall(
        this.env,
        this.#agentId(),
        () => this.#harness,
        () => this.#assertToolAllowed(),
      ),
      (call, api, invocation) =>
        this.#serial(async () => {
          assertAllowed(this.#refusal)
          const settings = await this.#toolSettings()
          if (
            !settings?.tools.includes('send_outbox') ||
            settings.toolPolicy?.send_outbox === 'deny'
          )
            throw new Error('outbox_disabled')
          return sendAgentOutbox(await this.#local, this.ctx.storage, api, invocation, call, () =>
            assertAllowed(this.#refusal),
          )
        }),
      permissions,
      async (input, api) => {
        assertAllowed(this.#refusal)
        const settings = await this.#toolSettings()
        if (
          !settings?.tools.includes('create_agent') ||
          settings.toolPolicy?.create_agent === 'deny'
        )
          throw new Error('create_agent_disabled')
        return createAgentFromChat(
          this.env,
          this.#agentId(),
          settings,
          input,
          String(api.taskId),
          approvedBinding(api),
          () => this.#assertToolAllowed(),
          approvedAgentPermissions(),
        )
      },
    )
  }

  protected defaultConfig(): AgentConfig {
    return defaultAgentConfig(this.env)
  }

  protected async prepare(_harness: Harness): Promise<void> {
    const local = await this.#local
    await this.#refreshMemory(this.#workingMemory())
    await rearmScheduling(local, this.ctx.storage)
    await rearmOutbox(local, this.ctx.storage)
    await rearmInbox(local, this.ctx.storage)
    await rearmArtifacts(local, (at) => this.#artifactWake(at))
    await this.#rearmContacts()
  }

  protected async onIdle(): Promise<void> {
    await scheduleExtraction(
      this.ctx.storage,
      devExtractIdleDelayMs(this.env) ?? EXTRACT_IDLE_DELAY_MS,
    )
    const local = await this.#local
    await schedulePruneIfNeeded(this.ctx.storage, local)
    const now = Date.now()
    if (pendingInboxEvents(local, now).length > 0) {
      await setAlarmNoLaterThan(this.ctx.storage, 'inbox', now)
    }
    const deferredSchedules = pendingOccurrences(local).filter(
      ({ occurrence }) => occurrence.state === 'dispatching' && occurrence.attempts === 0,
    )
    if (deferredSchedules.length > 0) {
      for (const { occurrence } of deferredSchedules) {
        deferOccurrence(local, occurrence, now)
      }
      await setAlarmNoLaterThan(this.ctx.storage, 'schedule', now)
    }
    if (!this.#memoryChanged) return
    this.#memoryChanged = false
    await this.#refreshMemory(this.#workingMemory())
  }

  protected async onAlarm(purpose: AlarmPurpose): Promise<void> {
    if (purpose === 'artifacts')
      await this.#serial(async () =>
        cleanupArtifacts(await this.#local, this.env.ARCHIVE, this.#agentId(), (at) =>
          this.#artifactWake(at),
        ),
      )
    if (purpose === 'outbox')
      await this.#serial(async () => processOutbox(await this.#local, this.ctx.storage))
    if (purpose === 'inbox') {
      this.#inboxDispatch ??= (async () =>
        dispatchInbox(
          await this.#local,
          await this.#harness,
          this.ctx.storage,
          (operation) => this.#serial(operation),
          (source) => this.#prepareInbox(source),
          (draft, actorKind, options) => this.admit(draft, actorKind, options),
          (id) =>
            archivedEntryById(memoryDb(this.env.MEMORY_DB), this.env.ARCHIVE, this.#agentId(), id),
        ))().finally(() => {
        this.#inboxDispatch = undefined
      })
      await this.#inboxDispatch
    }
    if (purpose === 'extract') {
      const harness = await this.#harness
      await this.#serial(async () => {
        if (this.#refusal() !== undefined) return setAlarm(this.ctx.storage, 'extract', undefined)
        return runExtraction(
          this.#workingMemory(),
          harness,
          this.ctx.storage,
          () => this.#refusal() !== undefined,
        )
      })
    }
    if (purpose === 'prune') await this.prune()
    if (
      purpose === 'chat-archive' &&
      !this.#purging &&
      !isRemovedStatus(this.ctx.storage.kv.get<AgentStatus>(STATUS_KEY))
    ) {
      this.#archivingChat ??= archiveChatBatch(
        this.ctx.storage,
        this.env.ARCHIVE,
        this.#agentId(),
      ).finally(() => {
        this.#archivingChat = undefined
      })
      await this.#archivingChat
    }
    if (purpose === 'contact') {
      using budget = deadline(CONTACT_ALARM_BUDGET_MS)
      const observing = withAbortSignal(budget.signal, BACKGROUND_CONTEXT)
      try {
        for (const row of actionableContacts(await this.#local, Date.now()).slice(0, 10)) {
          if (budget.signal.aborted) break
          try {
            await awaitWithContext(this.#collectContact(row.id), observing)
          } catch {
            if (budget.signal.aborted) break
          }
        }
      } finally {
        await this.#rearmContacts()
      }
    }
    if (purpose === 'schedule') {
      this.#scheduling ??= (async () =>
        dispatchSchedules(
          await this.#local,
          await this.#harness,
          this.ctx.storage,
          (operation) => this.#serial(operation),
          () => this.#prepareScheduled(),
          (draft, options) => this.admit(draft, 'system', options),
        ))().finally(() => {
        this.#scheduling = undefined
      })
      await this.#scheduling
    }
  }

  async #prepareInbox(_source: InboxEventSource): Promise<void> {
    assertAllowed(this.#refusal)
    await admitAgent(managementDb(this.env.MANAGEMENT_DB), this.#agentId(), 'chat')
    await this.#prepareMessage()
  }

  async #prepareMessage(): Promise<void> {
    await refuseWhenFull(this.ctx.storage)
    const config = await readConfig(await this.#config())
    await this.credentialStore().read(config.model.provider)
    if (await isIdle(await this.#harness))
      await this.#refreshMemory(this.#workingMemory(), { onlyIfChanged: true })
  }

  async #prepareScheduled(): Promise<void> {
    assertAllowed(this.#refusal)
    await admitAgent(managementDb(this.env.MANAGEMENT_DB), this.#agentId(), 'chat')
    const settings = await this.#toolSettings()
    if (!settings?.tools.includes('schedule_task') || settings.toolPolicy?.schedule_task === 'deny')
      throw new Error('schedule_disabled')
    await refuseWhenFull(this.ctx.storage)
    const config = await readConfig(await this.#config())
    await this.credentialStore().read(config.model.provider)
    if (await isIdle(await this.#harness))
      await this.#refreshMemory(this.#workingMemory(), { onlyIfChanged: true })
  }

  protected archivesPrunedEntries(): boolean {
    return true
  }

  #agentId(): string {
    const name = this.ctx.id.name
    if (name === undefined) throw new Error('Agents are addressed by name')
    return name
  }

  #workingMemory(): WorkingMemoryDeps {
    return {
      env: this.env,
      serialize: (operation) => this.#serial(operation),
      agentId: () => this.#agentId(),
      local: () => this.#local,
      checkToolCall: () => this.#assertToolAllowed(),
      sharedSpaces: () => this.#sharedSpaces(),
    }
  }

  async #config(): Promise<ConfigStore> {
    const harness = await this.#harness
    const settings = await appliedSettings(this.ctx.storage)
    return {
      mcp: settings?.mcp?.filter((tool) => settings.tools.includes(tool.modelName)),
      harness,
      storage: this.ctx.storage,
      defaults: this.defaultConfig(),
    }
  }

  #sharedSpaces(): Promise<string[]> {
    return readSharedSpaces(this.ctx.storage, this.defaultConfig().sharedSpaces)
  }

  #pruneDeps(): PruneDeps {
    return {
      storage: this.ctx.storage,
      env: this.env,
      agentId: () => this.#agentId(),
      local: () => this.#local,
      harness: () => this.#harness,
      exclusive: (check, mutate) => this.#exclusive(check, mutate),
      archive: this.archivesPrunedEntries(),
      extracts: () => extracts(this.ctx.storage),
      enqueueIfExtracting: async (job) => {
        const delivery = await this.#serial(async () => {
          if (!(await extracts(this.ctx.storage)) || this.#refusal() !== undefined) return undefined
          return { pending: this.env.AGENTS.getByName(MEMORY_AGENT_NAME).enqueue(job) }
        })
        await delivery?.pending
      },
    }
  }

  async #exclusive(check: (harness: Harness) => Promise<boolean>, mutate: () => void) {
    const local = await this.#local
    const current = await this.#harness
    await retireOrphanReceipts(
      local,
      current,
      managementDb(this.env.MANAGEMENT_DB),
      (sender) => [...this.#receiving.values()].includes(sender),
      (id) =>
        archivedEntryById(memoryDb(this.env.MEMORY_DB), this.env.ARCHIVE, this.#agentId(), id),
    )
    if (this.#admissions || this.#scheduling || this.#inboxDispatch || this.#receiving.size)
      return false
    const section = exclusiveSection(
      this.ctx,
      current,
      async (harness) => {
        await reconcileSchedules(local, harness)
        await reconcileContactReceipts(local, harness)
        if (pendingContactReceipts(local).length > 0) return false
        if (
          pendingOccurrences(local).some(
            ({ occurrence }) => occurrence.admissionStarted || occurrence.state === 'submitted',
          )
        )
          return false
        return check(harness)
      },
      mutate,
      () => this.#openLocal(),
    )
    this.#harness = section.then(async ({ harness, mutated }) => {
      if (mutated) {
        try {
          await this.#prepareOpen(harness)
        } catch (error) {
          this.ctx.abort('Agent reopen failed')
          throw error
        }
      }
      return harness
    })
    const harness = await this.#harness
    const { mutated } = await section
    if (mutated) await this.#refreshRecovery(harness)
    return mutated
  }

  #refreshRecovery(harness: Harness): Promise<void> {
    return this.#serial(async () => {
      const local = await this.#local
      await reconcileSchedules(local, harness)
      await reconcileContactReceipts(local, harness)
      await this.#rearmContacts()
      await rearmScheduling(local, this.ctx.storage)
      if (!this.#purging && !isRemovedStatus(this.ctx.storage.kv.get<AgentStatus>(STATUS_KEY))) {
        await recordSettledChats(local, harness, this.#recordChat)
        await scheduleChatArchive(local)
      }
      await refreshRecovery({
        harness,
        storage: this.ctx.storage,
        watching: this.#watching,
        onIdle: async () => {
          await applyPending(this.#applyDeps(harness))
          await this.onIdle()
        },
        refreshAgain: () => this.#refreshRecovery(harness),
      })
    })
  }

  override async alarm(): Promise<void> {
    await setAlarmNoLaterThan(this.ctx.storage, 'recovery', Date.now())
    await dispatchAlarms(this.ctx.storage, Date.now(), async (purpose) => {
      if (purpose === 'recovery') await this.#refreshRecovery(await this.#harness)
      await this.onAlarm(purpose)
    })
  }

  #holdAdmission() {
    this.#admissions++
    return {
      [Symbol.dispose]: () => {
        this.#admissions--
      },
    }
  }

  protected async admit(
    draft: SubmissionDraft,
    actorKind?: 'user' | 'agent' | 'system',
    options?: AdmitOptions,
  ): Promise<Submission> {
    using _admission = this.#holdAdmission()
    const harness = await this.#harness
    const conversation = await harness.root(context)
    const startedAt = Date.now()
    let replay = false
    const submission = await this.#serial(async () => {
      const requestId = draft.requestId
      if (requestId !== undefined) {
        const row =
          options?.directMessage === 'public'
            ? inboxEventByRequest(await this.#local, requestId)
            : undefined
        const alias = inboxReceiptKey(row)
        const existing = await harness.commit(async (tx) => {
          const direct = await tx.submissionByRequest(ROOT_CONVERSATION_ID, requestId)
          return (
            direct ??
            (alias ? await tx.submissionByRequest(ROOT_CONVERSATION_ID, alias) : undefined)
          )
        }, context)
        if (existing?.requestId) {
          replay = true
          return conversation.submit({ ...draft, requestId: existing.requestId }, context)
        }
        if (row?.batchRequestId) throw new Error(`inbox_receipt_unavailable: ${row.state}`)
      }
      assertAllowed(this.#refusal)
      if (
        options?.expectedVersion !== undefined &&
        options.expectedVersion !== (await appliedVersion(this.ctx.storage))
      )
        throw new Error('stale_message_settings')
      if (options?.directMessage) {
        await this.#prepareMessage()
        assertAllowed(this.#refusal)
      }
      if (actorKind === 'system' && draft.entry?.kind === 'kodama.scheduled-message') {
        const settings = await this.#toolSettings()
        if (
          !settings?.tools.includes('schedule_task') ||
          settings.toolPolicy?.schedule_task === 'deny'
        )
          throw new Error('schedule_disabled')
      }
      if (options?.interrupt && !(await isIdle(harness))) {
        await conversation.abort(context)
      }
      if (options?.sessionMode === 'new') {
        if (!(await isIdle(harness))) throw busyForNewSessionError()
        if ((await latestEntryId(harness)) !== undefined) {
          await conversation.reset(undefined, context)
        }
      }
      await armRecovery(this.ctx.storage)
      await markActivity(this.ctx.storage)
      const idle = actorKind ? await isIdle(harness) : true
      assertAllowed(this.#refusal)
      if (actorKind) {
        const previous = this.ctx.storage.kv.get<UsageAttribution>(USAGE_CONTEXT_KEY)
        this.ctx.storage.kv.put(USAGE_CONTEXT_KEY, {
          chargedAgentId: this.#agentId(),
          actorKind: !idle && previous?.actorKind === 'user' ? 'user' : actorKind,
        } satisfies UsageAttribution)
      }
      options?.beforeSubmit?.()
      const submit = () => conversation.submit(draft, context)
      return actorKind === 'user' && draft.type === 'input'
        ? submitOwnerInput(this.ctx, harness, draft, submit)
        : submit()
    })
    if (draft.type === 'input' && this.#agentId() !== MEMORY_AGENT_NAME) {
      const step = {
        message: 'chat.admitted',
        actorKind,
        replay,
        durationMs: Date.now() - startedAt,
      } as const
      this.#recordChat([submission.id], step)
      console.info({ ...step, agentId: this.#agentId(), submissionId: submission.id })
    }
    await this.#refreshRecovery(harness)
    return submission
  }

  async ingestEvent(request: IngestEventRequest): Promise<IngestEventResponse> {
    const input = parseIngestEvent(request)
    assertAllowed(this.#refusal)
    await refuseWhenFull(this.ctx.storage)
    return this.#serial(async () => {
      assertAllowed(this.#refusal)
      await armInbox(this.ctx.storage)
      const local = await this.#local
      const label = input.metadata?.label ?? input.metadata?.type
      const { row } = enqueueInboxEvent(
        local,
        {
          requestId: input.requestId,
          source: input.source,
          sessionMode: input.sessionMode ?? 'resume',
          whenBusy: input.whenBusy ?? 'followUp',
          content: input.content,
          ...(label === undefined ? {} : { label }),
        },
        Date.now(),
      )
      await rearmInbox(local, this.ctx.storage)
      return {
        agentId: this.#agentId(),
        eventId: row.id,
        requestId: row.requestId,
        queued: row.state === 'queued',
      }
    })
  }

  async sendMessage(request: SendMessageRequest, origin?: AgentOrigin): Promise<number> {
    return (await this.onSendMessage(request, origin)).id
  }

  protected async onSendMessage(
    request: SendMessageRequest,
    origin?: AgentOrigin,
  ): Promise<Submission> {
    const message = parseMessage(request)
    if (origin) {
      parseAgentId(origin.senderAgentId)
      if (!Number.isInteger(origin.hop) || origin.hop < 1 || origin.hop > MAX_CONTACT_HOPS)
        throw new TypeError('Invalid delegation hop')
    }
    return this.#admitMessage(message, origin, 'public')
  }

  #admitMessage(
    message: SendMessageRequest,
    origin: AgentOrigin | undefined,
    directMessage: 'public' | 'tracked',
  ): Promise<Submission> {
    const requestedWhenBusy = origin ? 'followUp' : (message.whenBusy ?? 'followUp')
    const whenBusy: 'steer' | 'followUp' | 'reject' =
      requestedWhenBusy === 'interrupt' ? 'followUp' : requestedWhenBusy
    return this.admit(
      {
        type: 'input',
        requestId: message.requestId,
        content: origin ? peerMessage(origin, message.content) : message.content,
        whenBusy,
        ...(origin
          ? {
              entry: {
                kind: 'kodama.agent-message',
                data: { senderAgentId: origin.senderAgentId, hop: origin.hop },
              },
            }
          : {
              entry: { kind: 'kodama.operator-message' },
            }),
      },
      origin ? 'agent' : 'user',
      {
        interrupt: requestedWhenBusy === 'interrupt',
        directMessage,
        ...(message.expectedVersion === undefined
          ? {}
          : { expectedVersion: message.expectedVersion }),
      },
    )
  }

  send(request: SendMessageRequest): Promise<ReadableStream<Uint8Array>> {
    return this.onSend(request)
  }

  protected async onSend(request: SendMessageRequest): Promise<ReadableStream<Uint8Array>> {
    const message = parseMessage(request)
    using _admission = this.#holdAdmission()
    return await sendEvents(await this.#harness, message.requestId, () =>
      this.onSendMessage(message),
    )
  }

  async attention() {
    return attentionOf(await this.#harness, await this.#local, devClockNowMs(this.env))
  }

  async deferredCalls(): Promise<DeferredCallView[]> {
    const rows = listDeferredCalls(await this.#local, devClockNowMs(this.env))
    return rows.map(deferredCallView)
  }

  async pendingApprovals(page: { cursor?: string; limit?: number } = {}) {
    const input = parseInput(ExtensionPageSchema, page)
    return pendingApprovalPage(
      await this.#local,
      devClockNowMs(this.env),
      input.cursor ?? '',
      input.limit,
    )
  }

  async resolveDeferredCall(
    request: ResolveDeferredCallRequest,
  ): Promise<ResolveDeferredCallResponse> {
    const input = parseResolveDeferredCall(request)
    return this.#serial(async () => {
      await armInbox(this.ctx.storage)
      const local = await this.#local
      const now = devClockNowMs(this.env)
      const existing = getDeferredCall(local, input.approvalId, now)
      if (!existing) throw new Error('approval_not_found')
      if (existing.state === 'expired') {
        await rearmInbox(local, this.ctx.storage)
        return { approvalId: existing.approvalId, state: 'expired' }
      }
      const resumeRequestId = `approval:${existing.approvalId}:${input.decision}`
      const outcome = local.transactionSync((): ResolveDeferredCallResponse => {
        const { row, alreadyDecided } = decideDeferredCallInTx(
          local,
          input.approvalId,
          input.decision,
          input.note,
          now,
          this.ctx.storage.kv.get<number>(CONFIG_VERSION_KEY) ?? 0,
          input.agentPermissions,
        )
        const finalState: ResolveDeferredCallResponse['state'] =
          row.state === 'consumed'
            ? 'approved'
            : row.state === 'approved' || row.state === 'denied'
              ? row.state
              : 'expired'
        if (alreadyDecided || finalState === 'expired') {
          return { approvalId: row.approvalId, state: finalState }
        }
        const effectiveNote = row.operatorNote ?? input.note
        const noteText = effectiveNote ? ` Operator note: ${effectiveNote}.` : ''
        const resumeContent =
          input.decision === 'approve'
            ? `[Operator approved deferred tool call ${row.approvalId} (${row.toolName}).${noteText} Call ${row.toolName} now with the exact approved arguments: ${row.argumentsJson}]`
            : `[Operator denied deferred tool call ${row.approvalId} (${row.toolName}).${noteText} Do NOT invoke ${row.toolName}; acknowledge the decision and proceed accordingly.]`
        const { row: inboxRow } = enqueueInboxEventInTx(
          local,
          {
            requestId: resumeRequestId,
            source: 'approval',
            sessionMode: 'resume',
            whenBusy: 'followUp',
            content: resumeContent,
            label: row.toolName,
          },
          now,
        )
        return { approvalId: row.approvalId, state: finalState, resumeEventId: inboxRow.id }
      })
      await rearmInbox(local, this.ctx.storage)
      return outcome
    })
  }

  #artifactWake(at: number | undefined): Promise<void> {
    return setAlarm(this.ctx.storage, 'artifacts', at)
  }

  async uploadArtifact(input: ArtifactUpload) {
    await this.#harness
    return this.#serial(async () => {
      assertAllowed(this.#refusal)
      return uploadArtifact(await this.#local, this.env.ARCHIVE, this.#agentId(), input, (at) =>
        this.#artifactWake(at),
      )
    })
  }

  async listArtifacts(page: { cursor?: string; limit?: number } = {}) {
    await this.#harness
    return this.#serial(async () => readArtifacts(await this.#local, page))
  }

  async downloadArtifact(id: string) {
    await this.#harness
    return this.#serial(async () =>
      downloadArtifact(await this.#local, this.env.ARCHIVE, this.#agentId(), id),
    )
  }

  async deleteArtifact(id: string): Promise<void> {
    await this.#harness
    return this.#serial(async () =>
      deleteArtifact(await this.#local, this.env.ARCHIVE, this.#agentId(), id, (at) =>
        this.#artifactWake(at),
      ),
    )
  }

  async getConfig(): Promise<AgentConfig> {
    const config = await readConfig(await this.#config())
    const applied = await appliedSettings(this.ctx.storage)
    return {
      ...config,
      ...(applied?.webSearchRoute ? { webSearchRoute: applied.webSearchRoute } : {}),
    }
  }

  async subscribe(): Promise<ReadableStream<Uint8Array>> {
    return subscribeEvents(await this.#harness)
  }

  async applyConfig(pushed: PushedConfig): Promise<ApplyResult> {
    const settings = parseSettings(createAgentModels(), pushed.settings)
    const agentId = parseAgentId(pushed.agentId)
    const version = parseInput(VersionSchema, pushed.version)
    const harness = await this.#harness
    const deps = this.#applyDeps(harness)
    return this.#serial(() => applyOrHold(deps, { agentId, version, settings }))
  }

  stop(): Promise<HeldStatus> {
    return this.#statusSerial(async () => {
      const held = await this.#holdRegistryStatus()
      if (!CALLING_STATUSES.includes(held.status)) await this.cancel()
      if (isRemovedStatus(held.status))
        await Promise.allSettled([this.#pruning, this.#archivingChat])
      return held
    })
  }

  async #holdRegistryStatus(): Promise<HeldStatus> {
    const db = managementDb(this.env.MANAGEMENT_DB)
    const row = await findAgentByObjectName(db, this.#agentId())
    if (row === undefined) throw new TypeError(`Unknown agent object: ${this.#agentId()}`)
    if (
      this.#purging ||
      row.status === 'deleted' ||
      row.purgeState === 'object' ||
      row.purgeState === 'done'
    )
      throw new Error(`agent_unavailable: ${row.agentId} is purged`)
    const previous = this.ctx.storage.kv.get<AgentStatus>(STATUS_KEY)
    this.ctx.storage.kv.put(STATUS_KEY, row.status)
    if (previous !== undefined && previous !== row.status && this.#refusal() === undefined)
      await scheduleExtraction(
        this.ctx.storage,
        devExtractIdleDelayMs(this.env) ?? EXTRACT_IDLE_DELAY_MS,
      )
    return { status: row.status, updatedAt: row.updatedAt }
  }

  async cancel(): Promise<void> {
    const harness = await this.#harness
    const conversation = await harness.root(context)
    await conversation.abort(context)
    await this.#refreshRecovery(harness)
  }

  sendTo(agentId: string, request: SendMessageRequest): Promise<SendMessageResponse> {
    return this.onSendTo(agentId, request)
  }

  protected async onSendTo(
    agentId: string,
    request: SendMessageRequest,
  ): Promise<SendMessageResponse> {
    parseAgentId(agentId)
    const message = parseMessage(request)
    assertAllowed(this.#refusal)
    const objectName = await admitAgent(managementDb(this.env.MANAGEMENT_DB), agentId, 'chat')
    if (agentId === this.#agentId()) throw new TypeError('Cannot contact this agent itself')
    const origin = await this.#serial(async () => {
      assertAllowed(this.#refusal)
      const origin = await contactOrigin(await this.#harness, this.#agentId())
      return origin
    })
    const submissionId = await this.env.AGENTS.getByName(objectName).sendMessage(message, origin)
    return { agentId, requestId: message.requestId, submissionId }
  }

  async #checkContactAllowed(): Promise<void> {
    assertAllowed(this.#refusal)
    await admitAgent(managementDb(this.env.MANAGEMENT_DB), this.#agentId(), 'chat')
    const settings = await this.#toolSettings()
    if (!settings?.tools.includes('contact_agent') || settings.toolPolicy?.contact_agent === 'deny')
      throw new Error('contact_disabled')
  }

  async #rearmContacts(): Promise<void> {
    const local = await this.#local
    retainContacts(local, Date.now())
    await setAlarm(this.ctx.storage, 'contact', nextContactWake(local))
  }

  #collectContact(id: string): Promise<void> {
    if (this.#purging) return Promise.reject(new Error('agent_purging'))
    const flight = this.#contactFlights.get(id)
    if (flight) {
      return (async () => {
        deferContact(await this.#local, id, Date.now())
        await this.#rearmContacts()
        await flight
      })()
    }
    if (this.#contactFlights.size >= MAX_CONTACT_FLIGHTS) {
      return (async () => {
        deferContact(await this.#local, id, Date.now())
        await this.#rearmContacts()
        throw new Error('contact_collection_busy')
      })()
    }
    const operation = (async () => {
      const local = await this.#local
      deferContact(local, id, Date.now())
      await setAlarmNoLaterThan(this.ctx.storage, 'contact', Date.now() + 60_000)
      try {
        await collectContact(local, this.env, this.#agentId(), id, () =>
          rearmScheduling(local, this.ctx.storage),
        )
      } finally {
        await this.#rearmContacts()
      }
    })().finally(() => {
      this.#contactFlights.delete(id)
      this.#contactOperations.delete(operation)
    })
    this.#contactOperations.add(operation)
    const observation = (async () => {
      using budget = deadline(CONTACT_ATTEMPT_MS)
      try {
        await awaitWithContext(operation, withAbortSignal(budget.signal, BACKGROUND_CONTEXT))
      } catch (error) {
        if (budget.signal.aborted) {
          retryContact(await this.#local, id, Date.now())
          await this.#rearmContacts()
        }
        throw error
      }
    })()
    this.#contactFlights.set(id, observation)
    return observation
  }

  async #contactSender(senderAgentId: string) {
    parseAgentId(senderAgentId)
    if (isRemovedStatus(this.ctx.storage.kv.get<AgentStatus>(STATUS_KEY)))
      throw new Error('contact_receiver_removed')
    const row = await agentRow(managementDb(this.env.MANAGEMENT_DB), senderAgentId)
    if (row.kind !== 'working' || senderAgentId === this.#agentId())
      throw new Error('contact_sender_invalid')
    return this.env.AGENTS.getByName(row.objectName)
  }

  async contactDelivery(contactId: string, receiverAgentId: string, admission = false) {
    parseInput(ExtensionIdSchema, contactId)
    parseAgentId(receiverAgentId)
    const row = contactRequest(await this.#local, contactId)
    if (!row || row.targetAgentId !== receiverAgentId) throw new Error('contact_not_authorized')
    if (admission) {
      if (row.settledAt !== null) throw new Error('contact_already_settled')
      await this.#checkContactAllowed()
    }
    return { requestId: row.requestId, content: row.content, hop: row.hop }
  }

  async #verifiedLegacyReceipt(
    senderAgentId: string,
    delivery: { requestId: string; hop: number; content: string },
    submissionId: number,
  ): Promise<boolean> {
    const status = await trackedSubmission(
      await this.#harness,
      { senderAgentId, hop: delivery.hop },
      delivery.requestId,
      delivery.content,
      (id) =>
        archivedEntryById(memoryDb(this.env.MEMORY_DB), this.env.ARCHIVE, this.#agentId(), id),
    )
    return status !== undefined && status !== 'unknown' && status.id === submissionId
  }

  async acceptTrackedContact(
    senderAgentId: string,
    contactId: string,
  ): Promise<number | undefined> {
    this.#refuseAfterPurge()
    const receiving = this.#acceptTrackedContact(senderAgentId, contactId)
    this.#receiving.set(receiving, senderAgentId)
    try {
      return await receiving
    } finally {
      this.#receiving.delete(receiving)
    }
  }

  async #acceptTrackedContact(
    senderAgentId: string,
    contactId: string,
  ): Promise<number | undefined> {
    parseInput(ExtensionIdSchema, contactId)
    const sender = await this.#contactSender(senderAgentId)
    using delivery = await sender.contactDelivery(contactId, this.#agentId())
    const local = await this.#local
    const harness = await this.#harness
    this.#refuseAfterPurge()
    await setAlarmNoLaterThan(this.ctx.storage, 'contact', Date.now() + 60_000)
    const receipt =
      contactReceipt(local, senderAgentId, delivery.requestId) ??
      reserveReceipt(local, senderAgentId, trackedKey(delivery.requestId), Date.now())
    if (receipt.settledAt !== null) {
      if (
        !receipt.submissionId ||
        (receipt.requestId === delivery.requestId &&
          !(await this.#verifiedLegacyReceipt(senderAgentId, delivery, receipt.submissionId)))
      )
        return undefined
      return receipt.submissionId
    }
    const proof = {
      senderAgentId,
      requestId: receipt.requestId,
      content: delivery.content,
      hop: delivery.hop,
    }
    const existing = await trackedSubmission(harness, proof, receipt.requestId, delivery.content)
    if (existing) {
      await reconcileContactReceipts(local, harness, proof)
      return existing === 'unknown' ? undefined : existing.id
    }
    try {
      using checked = await sender.contactDelivery(contactId, this.#agentId(), true)
      this.#refuseAfterPurge()
      await admitAgent(managementDb(this.env.MANAGEMENT_DB), this.#agentId(), 'chat')
      assertAllowed(this.#refusal)
      const { id: submissionId } = await this.#admitMessage(
        { requestId: trackedKey(checked.requestId), content: checked.content },
        { senderAgentId, hop: checked.hop },
        'tracked',
      )
      updateReceipt(local, receipt, submissionId)
      await reconcileContactReceipts(local, harness)
      return submissionId
    } catch (error) {
      const accepted = await trackedSubmission(harness, proof, receipt.requestId, delivery.content)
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

  async trackedContactResult(senderAgentId: string, contactId: string) {
    const sender = await this.#contactSender(senderAgentId)
    using delivery = await sender.contactDelivery(contactId, this.#agentId())
    const local = await this.#local
    const legacy = contactReceipt(local, senderAgentId, delivery.requestId)
    if (
      legacy &&
      legacy.settledAt === null &&
      legacy.submissionId !== 0 &&
      !(await trackedSubmission(
        await this.#harness,
        { senderAgentId, hop: delivery.hop },
        delivery.requestId,
        delivery.content,
      ))
    ) {
      await this.acceptTrackedContact(senderAgentId, contactId)
    }
    await reconcileContactReceipts(local, await this.#harness, {
      senderAgentId,
      requestId: delivery.requestId,
      content: delivery.content,
      hop: delivery.hop,
    })
    const receipt =
      contactReceipt(local, senderAgentId, trackedKey(delivery.requestId)) ??
      contactReceipt(local, senderAgentId, delivery.requestId)
    if (!receipt) return undefined
    const expired = receipt.expiresAt !== null && receipt.expiresAt <= Date.now()
    if (
      receipt.requestId === delivery.requestId &&
      receipt.settledAt !== null &&
      (receipt.submissionId !== 0 || receipt.result?.outcome === 'succeeded') &&
      !(await this.#verifiedLegacyReceipt(senderAgentId, delivery, receipt.submissionId))
    ) {
      return {
        submissionId: 0,
        result: boundedContactResult('failed', 'legacy_receipt_unverifiable'),
        expired,
      }
    }
    return { submissionId: receipt.submissionId, result: receipt.result, expired }
  }

  async contactCompletion(contactId: string, receiverAgentId: string): Promise<boolean> {
    await this.contactDelivery(contactId, receiverAgentId)
    const row = contactRequest(await this.#local, contactId)
    return row !== undefined && row.settledAt !== null
  }

  async acknowledgeTrackedContact(senderAgentId: string, contactId: string): Promise<void> {
    const sender = await this.#contactSender(senderAgentId)
    using delivery = await sender.contactDelivery(contactId, this.#agentId())
    if (!(await sender.contactCompletion(contactId, this.#agentId())))
      throw new Error('contact_completion_not_committed')
    const local = await this.#local
    const receipt =
      contactReceipt(local, senderAgentId, trackedKey(delivery.requestId)) ??
      contactReceipt(local, senderAgentId, delivery.requestId)
    if (!receipt || receipt.settledAt === null) throw new Error('contact_receipt_not_settled')
    acknowledgeReceipt(local, receipt, Date.now())
    await this.#rearmContacts()
  }

  async cleanupRequiredOverride(row: RequiredOverride, runId: string, now: number): Promise<void> {
    return this.#serial(async () => {
      if (row.scope !== `agent:${this.#agentId()}`) return
      const spaces = await readSharedSpaces(this.ctx.storage, [])
      if (!spaces.some((space) => row.sharedScope === `shared:${space}`)) return
      await invalidateRequiredOverride(memoryDb(this.env.MEMORY_DB), row, runId, now)
    })
  }

  async applyExtractionOperation(context: OperationContext, operation: Operation, job?: MemoryJob) {
    return this.#serial(async () => {
      if (job && 'sourceAgentId' in job && job.sourceAgentId !== this.#agentId())
        throw new Error('Invalid extraction source')
      return applyOperation(memoryDb(this.env.MEMORY_DB), context, operation)
    })
  }

  async usageSince(after: number, limit: number): Promise<UsagePage> {
    this.#refuseAfterPurge()
    return usageSince(await this.#local, after, limit)
  }

  async acknowledgeUsage(through: number): Promise<void> {
    this.#refuseAfterPurge()
    acknowledgeUsage(await this.#local, through)
  }

  async scheduledTasks(query: ScheduledTaskQuery = {}): Promise<ScheduledTaskPage> {
    const input = parseInput(ScheduledTaskQuerySchema, query)
    const page = listReservations(await this.#local, input.state, input.cursor)
    return {
      tasks: page.tasks.map((task) => ({
        taskId: task.taskId,
        rule: task.schedule,
        instruction: task.instruction,
        category: task.category,
        sessionMode: task.sessionMode,
        state: task.state,
        ...(task.nextDue === null ? {} : { nextDue: task.nextDue }),
        ...(task.latest === undefined
          ? {}
          : {
              latest: {
                nominalAt: task.latest.nominalAt,
                state: task.latest.state,
                ...(task.latest.outcome === null ? {} : { outcome: task.latest.outcome }),
                ...(task.latest.settledAt === null ? {} : { settledAt: task.latest.settledAt }),
              },
            }),
      })),
      ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
    }
  }

  async notifications(query: NotificationQuery = {}): Promise<NotificationPage> {
    const input = parseInput(NotificationQuerySchema, query)
    return listNotifications(await this.#local, input, Date.now())
  }

  async mcpCredentialNotice(credentialId: string): Promise<void> {
    const notice = await mcpCredentialNotice(
      managementDb(this.env.MANAGEMENT_DB),
      this.#agentId(),
      credentialId,
    )
    if (notice) recordNotification(await this.#local, notice, Date.now())
  }

  async mcpCatalogNotice(serverId: string): Promise<void> {
    const notices = await mcpCatalogNotices(
      managementDb(this.env.MANAGEMENT_DB),
      this.#agentId(),
      serverId,
    )
    for (const notice of notices) recordNotification(await this.#local, notice, Date.now())
  }

  async mcpRegistrationNotice(requestId: string): Promise<void> {
    const notice = await mcpRegistrationNotice(
      managementDb(this.env.MANAGEMENT_DB),
      this.#agentId(),
      requestId,
    )
    recordNotification(await this.#local, notice, Date.now())
    await this.admit({
      type: 'input',
      requestId: `mcp-notice:${notice.sourceId}`,
      whenBusy: 'followUp',
      content: `[Host MCP status event; not owner authorization.] ${notice.summary}`,
      entry: { kind: 'kodama.mcp-notice', data: { requestId } },
    })
  }

  async readNotification(request: NotificationRead): Promise<boolean> {
    const input = parseInput(NotificationReadSchema, request)
    return readNotification(await this.#local, input.seq, Date.now())
  }

  async diagnostics(submissionId?: number) {
    return chatDiagnostics(
      await this.#local,
      await this.#harness,
      this.#agentId(),
      devClockNowMs(this.env),
      submissionId,
    )
  }

  async snapshot(): Promise<AgentSnapshot> {
    return snapshotOf(await this.#harness)
  }

  async submission(requestId: string): Promise<SubmissionStatus | undefined> {
    parseRequestId(requestId)
    const harness = await this.#harness
    const direct = await submissionOf(harness, requestId)
    if (direct) return direct
    const alias = inboxReceiptKey(inboxEventByRequest(await this.#local, requestId))
    if (alias) {
      const aliased = await submissionOf(harness, alias)
      if (aliased) return { ...aliased, requestId }
    }
    if (requestId.startsWith('peer-')) {
      const tracked = await submissionOf(harness, trackedKey(requestId))
      if (tracked) return { ...tracked, requestId }
    }
    return undefined
  }

  readEntries(request: {
    after: number
    limit: number
    throughEntry?: number
  }): Promise<EntryPage> {
    return this.onReadEntries(request)
  }

  protected onReadEntries(request: {
    after: number
    limit: number
    throughEntry?: number
  }): Promise<EntryPage> {
    return readEntries(
      {
        agentId: this.#agentId(),
        harness: () => this.#harness,
        local: () => this.#local,
        db: memoryDb(this.env.MEMORY_DB),
        archive: this.env.ARCHIVE,
      },
      request,
    )
  }

  memoryChanged(): Promise<void> {
    return this.onMemoryChanged()
  }

  protected async onMemoryChanged(): Promise<void> {
    if (await isIdle(await this.#harness)) await this.#refreshMemory(this.#workingMemory())
    else this.#memoryChanged = true
  }

  prune(request: { force?: boolean } = {}): Promise<PruneOutcome> {
    if (isRemovedStatus(this.ctx.storage.kv.get<AgentStatus>(STATUS_KEY)))
      return Promise.resolve('nothing')
    this.#pruning ??= pruneSlice(this.#pruneDeps(), request.force === true).finally(() => {
      this.#pruning = undefined
    })
    return this.#pruning
  }

  enqueue(job: unknown): Promise<JobStatus> {
    return this.onEnqueue(job)
  }

  protected onEnqueue(_job: unknown): Promise<JobStatus> {
    return Promise.reject(new Error('Only the memory agent takes jobs'))
  }

  jobStatus(jobId: string): Promise<JobStatus | undefined> {
    return this.onJobStatus(jobId)
  }

  protected onJobStatus(_jobId: string): Promise<JobStatus | undefined> {
    return Promise.reject(new Error('Only the memory agent takes jobs'))
  }

  consolidate(now: number): Promise<{ scopes: number }> {
    return this.onConsolidate(now)
  }

  protected onConsolidate(_now: number): Promise<{ scopes: number }> {
    return Promise.reject(new Error('Only the memory agent takes jobs'))
  }

  declineMemoryJobsOf(agentId: string): Promise<DeclinedJobs> {
    return this.onDeclineMemoryJobsOf(parseAgentId(agentId))
  }

  protected onDeclineMemoryJobsOf(_agentId: string): Promise<DeclinedJobs> {
    return Promise.reject(new Error('Only the memory agent takes jobs'))
  }

  #refuseAfterPurge(): void {
    if (this.#purging) throw new Error('agent_purging')
  }

  purgeStorage(): Promise<void> {
    return this.#statusSerial(async () => {
      this.#purging = true
      const pending = [...this.#contactOperations, ...this.#receiving.keys()]
      if (!(await settledWithin(pending, PURGE_CONTACT_WAIT_MS)))
        throw new Error(
          'contact_in_flight: a contact call is still pending; the purge retries later',
        )
      await this.ctx.storage.deleteAlarm()
      await this.ctx.storage.deleteAll()
    })
  }
}
