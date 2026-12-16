/**
 * The `Agent` Durable Object: a working agent, and the base class of the memory agent.
 *
 * @see docs/agents.md — The Agent Durable Object
 *
 * @module
 */
import { createCodeExecutor } from '../tools/code/execute.ts'
import { artifactReadResult } from '../tools/artifacts.ts'
import {
  cleanupArtifacts,
  deleteArtifact,
  downloadArtifact,
  readArtifacts,
  rearmArtifacts,
  uploadArtifact,
} from '../artifacts/files.service.ts'
import type { ArtifactUpload } from '../extensions.ts'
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
import { CALLING_STATUSES } from '../control-plane/lifecycle.ts'
import type { HeldStatus } from '../control-plane/lifecycle.ts'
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
} from './contact.service.ts'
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
import { currentRunInputs } from './runtime/inputs.ts'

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
} from './permissions.service.ts'
import {
  armScheduling,
  dispatchSchedules,
  mutateSchedule,
  readSchedules,
  rearmScheduling,
  reconcileSchedules,
} from './scheduling.service.ts'
import {
  deferOccurrence,
  listReservations,
  pendingOccurrences,
} from './local-db/scheduled-tasks.repository.ts'

const context = BACKGROUND_CONTEXT

/**
 * One named object owns one working agent and its durable Pi session.
 *
 * @remarks
 * The class serves RPC and holds the object's in-memory state in private fields; the work is done
 * by plain functions in `src/agent/`, `src/agent/runtime/`, and `src/memory/`.
 *
 * System agents such as `MemoryAgent` (`src/agent/dedicated/memory/agent.ts`) extend it, live in the
 * same `AGENTS` namespace under reserved names (see `src/agent-object.ts`), and override the protected
 * hooks: {@link Agent.harnessOptions}, {@link Agent.defaultConfig}, {@link Agent.prepare},
 * {@link Agent.onIdle}, {@link Agent.onAlarm}, {@link Agent.archivesPrunedEntries},
 * {@link Agent.configChange}, and {@link Agent.prepareMemory}. A method
 * only a dedicated agent serves, such as {@link Agent.enqueue}, is declared here and rejects, so
 * one stub type covers every object in the namespace. TypeScript's `protected` does not exist at
 * runtime, so code holding the binding could call the hooks over RPC; only this Worker holds it.
 */
export class Agent extends DurableObject<AgentEnv> {
  /** Kodama's own tables in this object's SQLite, opened before the harness. */
  readonly #local: Promise<LocalDb>
  /** The open harness; replaced when pruning closes and reopens it. */
  #harness: Promise<Harness>
  /** Alarm updates and admissions that depend on them run one at a time. */
  readonly #serial = serialQueue()
  /** Registry state syncs run one at a time, so a late one never replaces a newer state. */
  readonly #statusSerial = serialQueue()
  /** Tasks the recovery alarm already watches. */
  readonly #watching = new Set<TaskId>()
  /** Host admissions may hold a harness before Pi records any task or submission. */
  #admissions = 0
  /** The pruning pass in progress; concurrent calls share it. */
  #pruning: Promise<PruneOutcome> | undefined
  /** Concurrent alarm/recovery callbacks share one bounded scheduling pass. */
  #scheduling: Promise<void> | undefined
  /** Concurrent inbox alarm callbacks share one bounded inbox dispatch pass. */
  #inboxDispatch: Promise<void> | undefined
  /** Concurrent observations share a single network operation per contact. */
  readonly #contactFlights = new Map<string, Promise<void>>()
  /** Purge drains each acceptance; receipt retention protects each still-verifying sender. */
  readonly #receiving = new Map<Promise<number | undefined>, string>()
  /** The network operations behind the flights, which can outlive their observers. */
  readonly #contactOperations = new Set<Promise<void>>()
  /** Set once the storage purge starts; no new contact flight may begin after it. */
  #purging = false
  /** A memory change arrived while the agent was busy; refresh at the next idle moment. */
  #memoryChanged = false
  /** Why the next external call must not happen, checked before each one. */
  readonly #refusal: Refusal
  readonly #credentials: ReturnType<typeof agentCredentialStore>
  readonly #refreshMemory = createMemoryRefresh(this.ctx.storage)
  readonly #web = createWebState()
  readonly #registry = createRegistry()
  #mcpExtension = defineExtension({ name: 'kodama-mcp' })
  readonly #mcpCall: ReturnType<typeof createMcpCall>
  /** The most recent code compilation; generated Worker caches are scoped to this agent. */
  readonly #executeCode: ReturnType<typeof createCodeExecutor>

  /** Open the local tables and the harness; every request waits until both are ready. */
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
    // Every request waits until the harness is open and prepared. The await comes first, so a
    // subclass has initialized its fields before opening calls its hooks.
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

  /**
   * A call that reaches the object of an agent whose purge decided to remove it, however late,
   * erases the storage that waking it created and is refused, so no path can leave storage behind
   * after the purge.
   */
  async #refuseIfPurged(): Promise<void> {
    const row = await findAgentByObjectName(managementDb(this.env.MANAGEMENT_DB), this.#agentId())
    if (row === undefined || (row.status !== 'deleted' && row.purgeState !== 'done')) return
    this.#purging = true
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
    throw new Error(`agent_unavailable: ${row.agentId} is purged`)
  }

  /** Open from local applied state, reusing the installed MCP definitions on a warm reopen. */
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
          // Dedicated jobs charge their requester, not the object's Pi input provenance.
          if (active?.jobId) return active
          const inputs = await currentRunInputs(await this.#harness, context)
          if (
            inputs?.some((entry) =>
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

  /**
   * Catch up and run the subclass hook before publishing the harness. Harness users wait on the
   * open promise, not on an input gate during a warm reopen. Reconciliation retries failed pulls.
   */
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

  /** Why the next external call must not happen; checked before each one. */
  protected refusal(): Refusal {
    return this.#refusal
  }

  /** The shared credential store used by working and dedicated agents. */
  protected credentialStore() {
    return this.#credentials.store
  }

  /** Drop decrypted values immediately after a management restriction change. */
  async invalidateCredentials(): Promise<void> {
    this.#credentials.invalidate()
  }

  /** How a version's settings become Pi's change; the memory agent has its own. */
  protected configChange(settings: AgentSettings): AgentChange {
    return agentChange(settings)
  }

  /**
   * Render the memory for a version's spaces without publishing its prompt before commit.
   */
  protected async prepareMemory(settings: AgentSettings): Promise<(() => void) | void> {
    return prepareAlwaysLoaded({
      ...this.#workingMemory(),
      sharedSpaces: async () => [...settings.sharedSpaces],
    })
  }

  /** What applying a version needs from this object. */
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

  /** Recheck the call's actual authority, including at boundaries reached after an await. */
  async #toolSettings(): Promise<AgentSettings | undefined> {
    const settings = toolSettings(this.ctx.storage)
    assertExecutionPermission(settings)
    return settings
  }

  #assertToolAllowed(): void {
    assertAllowed(this.#refusal)
    assertExecutionPermission(toolSettings(this.ctx.storage))
  }

  /** Runtime dependencies for enforcing per-tool approval policies (`ask` and `auto`). */
  #permissions(): PermissionDeps {
    return {
      local: () => this.#local,
      serialize: (operation) => this.#serial(operation),
      settings: async () => toolSettings(this.ctx.storage),
      now: () => devClockNowMs(this.env),
      inputs: async (invocation) => currentRunInputs(await this.#harness, invocation),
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

  /** The open harness; it changes when pruning closes and reopens it. */
  protected harness(): Promise<Harness> {
    return this.#harness
  }

  /** Kodama's own tables in this object's SQLite. */
  protected local(): Promise<LocalDb> {
    return this.#local
  }

  /**
   * Runtime options of the harness, read on every open so a changed registry or setting applies
   * after eviction. A working agent gets its tools and the long-term memory extension.
   */
  protected harnessOptions(): HarnessOptions {
    const permissions = this.#permissions()
    return createAgentOptions(
      this.env,
      [
        this.#mcpExtension,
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
        // Bound observation of every peer RPC; durable collection outlives this observer.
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
          // A transient RPC failure cannot erase the durable handle or cancel accepted work.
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
      // Not serialized: creation waits on the new agent's object, which must not hold up this one.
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

  /** The configuration a new agent starts with. */
  protected defaultConfig(): AgentConfig {
    return defaultAgentConfig(this.env)
  }

  /** The last step of opening, before recovery: a working agent refreshes its memory copy. */
  protected async prepare(_harness: Harness): Promise<void> {
    const local = await this.#local
    await this.#refreshMemory(this.#workingMemory())
    await rearmScheduling(local, this.ctx.storage)
    await rearmOutbox(local, this.ctx.storage)
    await rearmInbox(local, this.ctx.storage)
    await rearmArtifacts(local, (at) => this.#artifactWake(at))
    await this.#rearmContacts()
  }

  /**
   * Runs whenever Pi has no runnable task left: schedule extraction and pruning, wake any work
   * deferred while busy, and apply a memory change that arrived while busy.
   */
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

  /** Handle one due alarm purpose: extraction once idle, and pruning. */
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
        // A paused or archived agent queues no memory work; the pending activity waits for resume.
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
    if (purpose === 'contact') {
      using budget = deadline(CONTACT_ALARM_BUDGET_MS)
      const observing = withAbortSignal(budget.signal, BACKGROUND_CONTEXT)
      try {
        for (const row of actionableContacts(await this.#local, Date.now()).slice(0, 10)) {
          if (budget.signal.aborted) break
          try {
            await awaitWithContext(this.#collectContact(row.id), observing)
          } catch {
            // Stop observing the batch, not the exclusive attempt or its late durable writes.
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

  /** Admission checks for queued inbox events, checked lazily inside the inbox alarm handler. */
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

  /** Current admission checks, not permissions frozen at reservation creation. */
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

  /** Whether pruning archives entries to R2 before deleting them. */
  protected archivesPrunedEntries(): boolean {
    return true
  }

  /** This agent's ID, the name its object was created with. */
  #agentId(): string {
    const name = this.ctx.id.name
    if (name === undefined) throw new Error('Agents are addressed by name')
    return name
  }

  /** What the working agent's memory functions need from this object. */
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

  /** The stored configuration's location and defaults. */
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

  /** The shared spaces this agent reads, earliest first. */
  #sharedSpaces(): Promise<string[]> {
    return readSharedSpaces(this.ctx.storage, this.defaultConfig().sharedSpaces)
  }

  /** What pruning needs from this object. */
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
          // Start the handoff under the configuration fence, but wait for the other object outside it.
          return { pending: this.env.AGENTS.getByName(MEMORY_AGENT_NAME).enqueue(job) }
        })
        await delivery?.pending
      },
    }
  }

  /** Close the harness for `mutate` if `check` passes, then reopen it; see `exclusiveSection`. */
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
    // No await between this fence and publication: a later admission awaits the replacement.
    // Do not drain an admission under the input gate; it may be waiting on external I/O.
    if (this.#admissions || this.#scheduling || this.#inboxDispatch || this.#receiving.size)
      return false
    const section = exclusiveSection(
      this.ctx,
      current,
      async (harness) => {
        await reconcileSchedules(local, harness)
        await reconcileContactReceipts(local, harness)
        if (pendingContactReceipts(local).length > 0) return false
        // Never-admitted claims need pruning to recover from storage pressure. Preserve evidence
        // only after admission may have started or an accepted submission remains unresolved.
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
    // A queued idle refresh may be awaiting an alarm transaction held back by the input gate.
    // Release that gate before waiting for the serial queue again.
    if (mutated) await this.#refreshRecovery(harness)
    return mutated
  }

  /** Keep the recovery alarm in step with Pi's tasks; runs in the serial queue. */
  #refreshRecovery(harness: Harness): Promise<void> {
    return this.#serial(async () => {
      const local = await this.#local
      await reconcileSchedules(local, harness)
      await reconcileContactReceipts(local, harness)
      await this.#rearmContacts()
      await rearmScheduling(local, this.ctx.storage)
      await refreshRecovery({
        harness,
        storage: this.ctx.storage,
        watching: this.#watching,
        // A held version first, outside the overridable hook, which the memory agent replaces.
        onIdle: async () => {
          await applyPending(this.#applyDeps(harness))
          await this.onIdle()
        },
        refreshAgain: () => this.#refreshRecovery(harness),
      })
    })
  }

  /**
   * Dispatch independently claimed purposes. Recovery also covers old platform-only wakes;
   * its retry is durable before opening or refreshing Pi can fail.
   */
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

  /**
   * Durably admit input to the root conversation.
   *
   * @remarks
   * The recovery alarm is persisted first, in the serial queue, which also covers the window between
   * admission and Pi's scheduler.
   */
  protected async admit(
    draft: SubmissionDraft,
    actorKind?: 'user' | 'agent' | 'system',
    options?: AdmitOptions,
  ): Promise<Submission> {
    using _admission = this.#holdAdmission()
    const harness = await this.#harness
    const conversation = await harness.root(context)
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
        if (existing?.requestId)
          return conversation.submit({ ...draft, requestId: existing.requestId }, context)
        // Dispatch owns a reserved alias even in the gap before Pi accepts it.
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
      // stop() may have installed a refusal during the asynchronous admission checks.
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
    await this.#refreshRecovery(harness)
    return submission
  }

  /**
   * Fast-ack event ingestion: validate, persist durably to `event_inbox`, and arm the inbox
   * alarm without waiting for OAuth, D1, or Pi admission.
   */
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

  /**
   * Durably admit a message from a user or another agent, without waiting for the answer.
   *
   * @returns The submission ID.
   * @throws {@link TypeError} When the message is invalid.
   * @throws When the database is above the hard storage limit, or the selected provider has no
   * credentials.
   */
  async sendMessage(request: SendMessageRequest, origin?: AgentOrigin): Promise<number> {
    return (await this.onSendMessage(request, origin)).id
  }

  /** Admit working-agent input; dedicated agents may reject input outside their job queue. */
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

  /**
   * Admit a message and stream its run as SSE until its submission settles.
   *
   * @throws {@link TypeError} When the message is invalid; nothing is admitted.
   */
  send(request: SendMessageRequest): Promise<ReadableStream<Uint8Array>> {
    return this.onSend(request)
  }

  /** Stream working-agent input through the overridable admission path. */
  protected async onSend(request: SendMessageRequest): Promise<ReadableStream<Uint8Array>> {
    const message = parseMessage(request)
    using _admission = this.#holdAdmission()
    return await sendEvents(await this.#harness, message.requestId, () =>
      this.onSendMessage(message),
    )
  }

  /** Project existing execution, contact, and approval waits without changing execution or notifying. */
  async attention() {
    return attentionOf(await this.#harness, await this.#local, devClockNowMs(this.env))
  }

  /** List recent and pending deferred tool call approvals, newest first. */
  async deferredCalls(): Promise<DeferredCallView[]> {
    const rows = listDeferredCalls(await this.#local, devClockNowMs(this.env))
    return rows.map(deferredCallView)
  }

  /** Page pending approvals by stable ID without including settled decisions. */
  async pendingApprovals(page: { cursor?: string; limit?: number } = {}) {
    const input = parseInput(ExtensionPageSchema, page)
    return pendingApprovalPage(
      await this.#local,
      devClockNowMs(this.env),
      input.cursor ?? '',
      input.limit,
    )
  }

  /**
   * Record operator approval or denial for a deferred tool call and queue a follow-up inbox
   * event to resume the conversation when undecided.
   */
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
        // The decision and its initial resume commit together. Retention of the inbox row
        // (or its older public-compatible key) does not affect decision replay.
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

  /** Persist cleanup in the object's shared purpose-based alarm scheduler. */
  #artifactWake(at: number | undefined): Promise<void> {
    return setAlarm(this.ctx.storage, 'artifacts', at)
  }

  /** Upload arbitrary bytes without interpreting their extension or declared media type. */
  async uploadArtifact(input: ArtifactUpload) {
    await this.#harness
    return this.#serial(async () => {
      assertAllowed(this.#refusal)
      return uploadArtifact(await this.#local, this.env.ARCHIVE, this.#agentId(), input, (at) =>
        this.#artifactWake(at),
      )
    })
  }

  /** Read only this object's unexpired metadata. */
  async listArtifacts(page: { cursor?: string; limit?: number } = {}) {
    await this.#harness
    return this.#serial(async () => readArtifacts(await this.#local, page))
  }

  /** Return bytes through private RPC, never an executable public response or R2 URL. */
  async downloadArtifact(id: string) {
    await this.#harness
    return this.#serial(async () =>
      downloadArtifact(await this.#local, this.env.ARCHIVE, this.#agentId(), id),
    )
  }

  /** Hide immediately and retry interrupted storage deletion using the shared alarm. */
  async deleteArtifact(id: string): Promise<void> {
    await this.#harness
    return this.#serial(async () =>
      deleteArtifact(await this.#local, this.env.ARCHIVE, this.#agentId(), id, (at) =>
        this.#artifactWake(at),
      ),
    )
  }

  /** The stored configuration. */
  async getConfig(): Promise<AgentConfig> {
    const config = await readConfig(await this.#config())
    const applied = await appliedSettings(this.ctx.storage)
    return {
      ...config,
      ...(applied?.webSearchRoute ? { webSearchRoute: applied.webSearchRoute } : {}),
    }
  }

  /** An SSE stream of this agent's events, starting with a snapshot. */
  async subscribe(): Promise<ReadableStream<Uint8Array>> {
    return subscribeEvents(await this.#harness)
  }

  /**
   * Apply a configuration version pushed from the registry: now when idle, otherwise at the next
   * idle moment. Idempotent by version number.
   *
   * @throws {@link TypeError} When the settings, the agent ID, or the version number is invalid.
   */
  async applyConfig(pushed: PushedConfig): Promise<ApplyResult> {
    const settings = parseSettings(createAgentModels(), pushed.settings)
    const agentId = parseAgentId(pushed.agentId)
    // The version orders every later push, so a malformed one must never be stored.
    const version = parseInput(VersionSchema, pushed.version)
    const harness = await this.#harness
    const deps = this.#applyDeps(harness)
    return this.#serial(() => applyOrHold(deps, { agentId, version, settings }))
  }

  /**
   * Take this agent's state from the registry, then, when that state stops external calls, stop the
   * current run and withdraw queued input as {@link Agent.cancel} does. Each call reads the registry
   * again in turn, so one that arrives late still leaves the newest state, and one that arrives
   * after the agent was resumed or restored leaves its work running. The state takes effect at the
   * next external call, even in the middle of a turn.
   *
   * @returns The state the object now holds and the version of the registry row it came from.
   * @throws {@link TypeError} When the registry has no agent for this object.
   * @throws {@link Error} `agent_unavailable:` once the purge has reached the object, writing
   *   nothing.
   */
  stop(): Promise<HeldStatus> {
    return this.#statusSerial(async () => {
      const held = await this.#holdRegistryStatus()
      if (!CALLING_STATUSES.includes(held.status)) await this.cancel()
      // The purge drains the archive once the stop is confirmed; a pass still writing must end first.
      if (isRemovedStatus(held.status)) await this.#pruning?.catch(() => 'nothing')
      return held
    })
  }

  async #holdRegistryStatus(): Promise<HeldStatus> {
    const db = managementDb(this.env.MANAGEMENT_DB)
    const row = await findAgentByObjectName(db, this.#agentId())
    if (row === undefined) throw new TypeError(`Unknown agent object: ${this.#agentId()}`)
    // Once the purge reaches the object, its storage is removed; writing it would recreate it.
    if (
      this.#purging ||
      row.status === 'deleted' ||
      row.purgeState === 'object' ||
      row.purgeState === 'done'
    )
      throw new Error(`agent_unavailable: ${row.agentId} is purged`)
    const previous = this.ctx.storage.kv.get<AgentStatus>(STATUS_KEY)
    this.ctx.storage.kv.put(STATUS_KEY, row.status)
    // Extraction held back while the agent could not call resumes from the idle delay.
    if (previous !== undefined && previous !== row.status && this.#refusal() === undefined)
      await scheduleExtraction(
        this.ctx.storage,
        devExtractIdleDelayMs(this.env) ?? EXTRACT_IDLE_DELAY_MS,
      )
    return { status: row.status, updatedAt: row.updatedAt }
  }

  /**
   * Stop the current run, including a retry wait, and withdraw queued input.
   *
   * @remarks
   * Affected submissions settle as `unanswered`; history and configuration are kept. Resolves once
   * the agent is idle.
   */
  async cancel(): Promise<void> {
    const harness = await this.#harness
    const conversation = await harness.root(context)
    await conversation.abort(context)
    await this.#refreshRecovery(harness)
  }

  /**
   * Deliver a message to another agent; acceptance does not wait for its model response.
   *
   * @throws {@link TypeError} When the target ID or the message is invalid, or the registry has no
   * working agent with that ID.
   * @throws {@link Error} When this agent's state stops external calls, or the target's state does
   * not admit messages.
   */
  sendTo(agentId: string, request: SendMessageRequest): Promise<SendMessageResponse> {
    return this.onSendTo(agentId, request)
  }

  /** Deliver peer input only for agent kinds that support conversation delivery. */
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

  /** Current sender restrictions are checked again on every new or recovered peer admission. */
  async #checkContactAllowed(): Promise<void> {
    assertAllowed(this.#refusal)
    await admitAgent(managementDb(this.env.MANAGEMENT_DB), this.#agentId(), 'chat')
    const settings = await this.#toolSettings()
    if (!settings?.tools.includes('contact_agent') || settings.toolPolicy?.contact_agent === 'deny')
      throw new Error('contact_disabled')
  }

  /** Recover all pending work and retention from durable state, not in-memory observers. */
  async #rearmContacts(): Promise<void> {
    const local = await this.#local
    retainContacts(local, Date.now())
    await setAlarm(this.ctx.storage, 'contact', nextContactWake(local))
  }

  /**
   * Bound observation, not remote effects: a timed-out RPC still owns its flight until it settles.
   * Re-observers share the same deadline and cannot launch overlapping attempts. Late results keep
   * the normal save/notification/ack order and RPC disposal. The cap also bounds hung ack flights.
   */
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
      // The batch may stop observing before this attempt does. Do not rearm a past-due busy loop.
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
      // Never release exclusivity merely because an observer's deadline expired.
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

  /** Resolve the registered sender; a caller-supplied sender ID alone never authenticates a peer. */
  async #contactSender(senderAgentId: string) {
    parseAgentId(senderAgentId)
    if (isRemovedStatus(this.ctx.storage.kv.get<AgentStatus>(STATUS_KEY)))
      throw new Error('contact_receiver_removed')
    const row = await agentRow(managementDb(this.env.MANAGEMENT_DB), senderAgentId)
    if (row.kind !== 'working' || senderAgentId === this.#agentId())
      throw new Error('contact_sender_invalid')
    return this.env.AGENTS.getByName(row.objectName)
  }

  /** Internal verification: only an immutable outbox addressed to this receiver grants delivery. */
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

  /** Stable receiver admission recovers the stop before or after Pi accepts the same request. */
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
      // Known pre-admission refusals are safe, bounded results, not raw provider exceptions.
      if (
        error instanceof Error &&
        /^(contact_disabled|agent_restricted|agent_unavailable:|credential_unavailable:|storage_maintenance:)/.test(
          error.message,
        )
      ) {
        // A proven storage refusal must release the fence so pruning can make progress.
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

  /** Internal peer read validates the sender's persisted target, never arbitrary sender arguments. */
  async trackedContactResult(senderAgentId: string, contactId: string) {
    const sender = await this.#contactSender(senderAgentId)
    using delivery = await sender.contactDelivery(contactId, this.#agentId())
    const local = await this.#local
    const legacy = contactReceipt(local, senderAgentId, delivery.requestId)
    // A pre-upgrade sender can already be polling a public inbox alias that never accepted its peer message.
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

  /** Internal acknowledgement proof is derived from the sender's committed terminal state. */
  async contactCompletion(contactId: string, receiverAgentId: string): Promise<boolean> {
    await this.contactDelivery(contactId, receiverAgentId)
    const row = contactRequest(await this.#local, contactId)
    return row !== undefined && row.settledAt !== null
  }

  /** Ack only after sender result plus notification committed atomically; replay does not extend TTL. */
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

  /** Internal daily cleanup: do not let a config apply race the eligibility check and D1 commit. */
  async cleanupRequiredOverride(row: RequiredOverride, runId: string, now: number): Promise<void> {
    return this.#serial(async () => {
      if (row.scope !== `agent:${this.#agentId()}`) return
      // No defaults: absent or corrupt applied evidence never authorizes a permanent write.
      const spaces = await readSharedSpaces(this.ctx.storage, [])
      if (!spaces.some((space) => row.sharedScope === `shared:${space}`)) return
      await invalidateRequiredOverride(memoryDb(this.env.MEMORY_DB), row, runId, now)
    })
  }

  /** Serialize memory commits and check the job's source identity; memory cannot change settings. */
  async applyExtractionOperation(context: OperationContext, operation: Operation, job?: MemoryJob) {
    return this.#serial(async () => {
      if (job && 'sourceAgentId' in job && job.sourceAgentId !== this.#agentId())
        throw new Error('Invalid extraction source')
      return applyOperation(memoryDb(this.env.MEMORY_DB), context, operation)
    })
  }

  /** Internal accounting export, including inactive and dedicated agents. */
  async usageSince(after: number, limit: number): Promise<UsagePage> {
    this.#refuseAfterPurge()
    return usageSince(await this.#local, after, limit)
  }

  /** Acknowledge a D1-committed prefix and perform safe local detail retention. */
  async acknowledgeUsage(through: number): Promise<void> {
    this.#refuseAfterPurge()
    acknowledgeUsage(await this.#local, through)
  }

  /** This agent's reservations with their next nominal times and newest execution. */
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

  /** Newest-first agent-wide inbox; reading metadata never admits model input. */
  async notifications(query: NotificationQuery = {}): Promise<NotificationPage> {
    const input = parseInput(NotificationQuerySchema, query)
    return listNotifications(await this.#local, input, Date.now())
  }

  /** Revocation notices remain valid after management removes the grants and references. */
  async mcpCredentialNotice(credentialId: string): Promise<void> {
    const notice = await mcpCredentialNotice(
      managementDb(this.env.MANAGEMENT_DB),
      this.#agentId(),
      credentialId,
    )
    if (notice) recordNotification(await this.#local, notice, Date.now())
  }

  /** Internal invalidation reads current D1 state; the caller cannot supply inbox text. */
  async mcpCatalogNotice(serverId: string): Promise<void> {
    const notices = await mcpCatalogNotices(
      managementDb(this.env.MANAGEMENT_DB),
      this.#agentId(),
      serverId,
    )
    for (const notice of notices) recordNotification(await this.#local, notice, Date.now())
  }

  /** Internal registration completion is deduplicated and never carries owner authority. */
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

  /** Mark exactly one sequence read; returns false for missing or expired notifications. */
  async readNotification(request: NotificationRead): Promise<boolean> {
    const input = parseInput(NotificationReadSchema, request)
    return readNotification(await this.#local, input.seq, Date.now())
  }

  /** Committed user and assistant messages, and whether the agent is busy. */
  async snapshot(): Promise<AgentSnapshot> {
    return snapshotOf(await this.#harness)
  }

  /**
   * The status of the submission with this request ID, if there is one.
   *
   * @throws {@link TypeError} When `requestId` is invalid.
   */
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

  /**
   * Conversation text after entry `after`, oldest first, for the memory agent's extraction.
   *
   * @remarks
   * Entries already pruned are read from their archived segment in R2.
   */
  readEntries(request: {
    after: number
    limit: number
    throughEntry?: number
  }): Promise<EntryPage> {
    return this.onReadEntries(request)
  }

  /** Read source entries for extraction; dedicated agents can refuse extraction of scratch work. */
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

  /**
   * The memory agent changed this agent's memory: refresh the copy now if idle, else when next idle.
   */
  memoryChanged(): Promise<void> {
    return this.onMemoryChanged()
  }

  /** Refresh working memory without imposing that policy on dedicated agents. */
  protected async onMemoryChanged(): Promise<void> {
    if (await isIdle(await this.#harness)) await this.#refreshMemory(this.#workingMemory())
    else this.#memoryChanged = true
  }

  /**
   * Archive and delete one bounded slice, scheduling another wake if still over the threshold.
   * With `force`, run once. Concurrent calls share the running pass. A deleted agent archives
   * nothing more: its archive is being drained.
   */
  prune(request: { force?: boolean } = {}): Promise<PruneOutcome> {
    if (isRemovedStatus(this.ctx.storage.kv.get<AgentStatus>(STATUS_KEY)))
      return Promise.resolve('nothing')
    this.#pruning ??= pruneSlice(this.#pruneDeps(), request.force === true).finally(() => {
      this.#pruning = undefined
    })
    return this.#pruning
  }

  /**
   * Queue a memory job. Only the memory agent takes jobs.
   *
   * @throws Always, unless overridden by `MemoryAgent`.
   */
  enqueue(job: unknown): Promise<JobStatus> {
    return this.onEnqueue(job)
  }

  /** Dedicated job admission; public RPC dispatch must not depend on constructor-return overrides. */
  protected onEnqueue(_job: unknown): Promise<JobStatus> {
    return Promise.reject(new Error('Only the memory agent takes jobs'))
  }

  /**
   * A memory job's status. Only the memory agent has jobs.
   *
   * @throws Always, unless overridden by `MemoryAgent`.
   */
  jobStatus(jobId: string): Promise<JobStatus | undefined> {
    return this.onJobStatus(jobId)
  }

  /** Read dedicated job state through the same hook path in development and production. */
  protected onJobStatus(_jobId: string): Promise<JobStatus | undefined> {
    return Promise.reject(new Error('Only the memory agent takes jobs'))
  }

  /**
   * The daily consolidation. Only the memory agent consolidates.
   *
   * @throws Always, unless overridden by `MemoryAgent`.
   */
  consolidate(now: number): Promise<{ scopes: number }> {
    return this.onConsolidate(now)
  }

  /** Dedicated consolidation policy; working agents never accept these jobs. */
  protected onConsolidate(_now: number): Promise<{ scopes: number }> {
    return Promise.reject(new Error('Only the memory agent takes jobs'))
  }

  /**
   * Decline the queued memory jobs about a purged agent, and stop the one running about it. Only
   * the memory agent has jobs.
   *
   * @returns How many jobs were declined, and whether one about the agent was running; until none
   *   is, the purge leaves the agent's memory for a later run.
   * @throws Always, unless overridden by `MemoryAgent`.
   */
  declineMemoryJobsOf(agentId: string): Promise<DeclinedJobs> {
    return this.onDeclineMemoryJobsOf(parseAgentId(agentId))
  }

  /** Dedicated job cleanup; working agents have no job queue. */
  protected onDeclineMemoryJobsOf(_agentId: string): Promise<DeclinedJobs> {
    return Promise.reject(new Error('Only the memory agent takes jobs'))
  }

  // A purge run that stalled past its lease may still call; writing would recreate the storage.
  #refuseAfterPurge(): void {
    if (this.#purging) throw new Error('agent_purging')
  }

  /**
   * Remove all of this object's storage and its alarm: the last step of purging a deleted agent.
   * The registry guards every path to the object first, and a contact call already in flight is
   * waited for, so nothing recreates its storage after.
   *
   * @throws {@link Error} `contact_in_flight` when a contact call is still pending after a short
   *   wait; nothing is removed, and the next purge run tries again.
   */
  purgeStorage(): Promise<void> {
    // After any status write already reading the registry, which refuses every later one.
    return this.#statusSerial(async () => {
      this.#purging = true
      // A flight settling after the purge would rearm the contact alarm and recreate storage.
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
