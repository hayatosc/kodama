import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { CredentialStore } from '@earendil-works/pi-ai'
import { defineExtension, section } from '@earendil-works/pi-durable'
import type {
  Extension,
  Harness,
  HarnessOptions,
  Registry,
  SubmissionId,
} from '@earendil-works/pi-durable'
import { managementDb } from '../control-plane/db.ts'
import { activeMainAgent } from '../control-plane/main-agent.repository.ts'
import type { ManagementCall } from '../control-plane/workflows/agents.service.ts'
import { createAgentModels } from '../control-plane/models.ts'
import { openaiBaseUrl } from '../env.ts'
import {
  confirmHandoff,
  handoffReceipts,
  proposeHandoff,
} from '../control-plane/workflows/handoff.service.ts'
import {
  discoverWorkspaces,
  workspaceOverview,
  workspaceStatus,
} from '../control-plane/workflows/workspace-discovery.service.ts'
import { findProviderSearchModel } from '../control-plane/search-model.repository.ts'
import { agentRowByObjectName, resolveAgentRef } from '../control-plane/registry.service.ts'
import type { agentCredentialStore } from '../credentials/runtime.service.ts'
import { devClockNowMs, type AgentEnv } from '../env.ts'
import { toolPage } from '../lib/tool-output.ts'
import { createMcpRegistrationCall } from '../mcp/registration/chat-input.ts'
import { archivedEntryById } from '../memory/archive/reader.ts'
import { memoryDb } from '../memory/store/db.ts'
import type { WorkingMemoryDeps } from '../memory/working/deps.ts'
import type { AgentSettings } from '../protocol.ts'
import { statusTools } from '../tools/status.ts'
import {
  HandoffConfirmRequestSchema,
  HandoffKeySchema,
  HandoffProposalInputSchema,
  parseInput,
} from '../validation.ts'
import { artifactReadResult } from '../tools/artifacts.ts'
import type { ArtifactMetadata, ArtifactUpload } from '../contracts.ts'
import type { createCodeExecutor } from '../tools/code/execute.ts'
import type { ContactAgent } from '../tools/contact.ts'
import { executeWeb, type createWebState } from '../tools/web/execute.ts'
import {
  deleteArtifact,
  downloadArtifact,
  readArtifacts,
  uploadArtifact,
} from './artifacts.service.ts'
import { createAgentOptions } from './config.ts'
import { checkAgentFromChat, createAgentFromChat } from './create-agent.service.ts'
import { checkFleetMutation, executeFleetTool, isFleetMutationTool } from './fleet.service.ts'
import type { LocalDb } from './local-db/local.ts'
import type { UsageAttribution } from './local-db/usage.repository.ts'
import { createWorkingMemoryExtension } from './memory-extension.ts'
import { sendAgentOutbox } from './outbox.service.ts'
import {
  approvedAgentOverrides,
  approvedBinding,
  approvedSelection,
  consumeMutationApproval,
  currentToolTrace,
  mutationResume,
  wrapToolsWithPermissions,
  type PermissionDeps,
} from './permissions.service.ts'
import type { chatRecorder } from './runtime/chat-archive.ts'
import { CONFIG_VERSION_KEY, toolSettings } from './runtime/config-apply.ts'
import { attachmentExtension } from './runtime/attachments.ts'
import { backgroundContextExtension } from './runtime/background-context.ts'
import { chatDiagnosticsExtension } from './runtime/diagnostics.ts'
import { currentRunProvenance, operatorInput } from './runtime/inputs.ts'
import { mutationInputs } from './approval-resume.ts'
import { assertAllowed, toolGuardExtension, type Refusal } from './runtime/restrictions.ts'
import { USAGE_CONTEXT_KEY } from './runtime/usage.ts'
import {
  armScheduling,
  mutateSchedule,
  readSchedules,
  rearmScheduling,
} from './scheduling/scheduling.service.ts'

export interface PermissionWiringDeps {
  env: AgentEnv
  storage: DurableObjectStorage
  agentId: () => string
  local: () => Promise<LocalDb>
  harness: () => Promise<Harness>
  serial: <T>(operation: () => Promise<T>) => Promise<T>
  recordChat: ReturnType<typeof chatRecorder>
  toolSettings: () => Promise<AgentSettings | undefined>
}

export function createPermissionDeps(deps: PermissionWiringDeps): PermissionDeps {
  return {
    local: deps.local,
    serialize: (operation) => deps.serial(operation),
    settings: async () => toolSettings(deps.storage),
    now: () => devClockNowMs(deps.env),
    recordChat: deps.recordChat,
    provenance: async (invocation) => currentRunProvenance(await deps.harness(), invocation),
    archivedEntry: (id) =>
      archivedEntryById(memoryDb(deps.env.MEMORY_DB), deps.env.ARCHIVE, deps.agentId(), id),
    configVersion: () => deps.storage.kv.get<number>(CONFIG_VERSION_KEY) ?? 0,
    onDeferred: async () => rearmScheduling(await deps.local(), deps.storage),
    precheck: async (toolName, args, api) => {
      if (
        (toolName === 'contact_agent' || toolName === 'inspect_agent') &&
        typeof args === 'object' &&
        args !== null &&
        'target' in args &&
        typeof args.target === 'string'
      ) {
        const target = await resolveAgentRef(managementDb(deps.env.MANAGEMENT_DB), args.target)
        return {
          binding: target.agentId,
          detail:
            toolName === 'inspect_agent'
              ? 'skill' in args && typeof args.skill === 'string'
                ? `${target.displayName} のスキル「${args.skill}」の本文を確認`
                : `${target.displayName} の設定・スキル一覧・定期実行を確認`
              : `Contact agent ${target.agentId}`,
        }
      }
      if (isFleetMutationTool(toolName)) {
        return checkFleetMutation(deps.env, deps.agentId(), toolName, args, String(api.taskId))
      }
      if (toolName !== 'create_agent') return undefined
      const applied = await deps.toolSettings()
      if (!applied) return undefined
      return checkAgentFromChat(deps.env, deps.agentId(), applied, args, String(api.taskId))
    },
  }
}

export interface AgentHarnessDeps {
  env: AgentEnv
  storage: DurableObjectStorage
  agentId: () => string
  local: () => Promise<LocalDb>
  harness: () => Promise<Harness>
  serial: <T>(operation: () => Promise<T>) => Promise<T>
  refusal: Refusal
  credentials: CredentialStore
  scopedCredentials: ReturnType<typeof agentCredentialStore>['scoped']
  registry: Registry
  mcpExtension: Extension
  recordChat: ReturnType<typeof chatRecorder>
  web: ReturnType<typeof createWebState>
  executeCode: ReturnType<typeof createCodeExecutor>
  workingMemory: () => WorkingMemoryDeps
  toolSettings: () => Promise<AgentSettings | undefined>
  assertToolAllowed: () => void
  artifactWake: (at: number | undefined) => Promise<void>
  onArtifactCreated?: (upload: ArtifactUpload, file: ArtifactMetadata) => Promise<void>
  readWorkspaceArtifact?: (
    artifactId: string,
  ) => Promise<(ArtifactMetadata & { bytes: Uint8Array }) | undefined>
  contactTool: ContactAgent
  permissions: PermissionDeps
  workTools?: ReadonlySet<string>
  outboxQuestionOnly?: boolean
  onToolBlocked?: (toolName: string, reason: string) => void | Promise<void>
}

export function buildAgentHarnessOptions(deps: AgentHarnessDeps): HarnessOptions {
  return createAgentOptions(
    deps.env,
    [
      deps.mcpExtension,
      backgroundContextExtension(deps.harness, deps.local),
      attachmentExtension(async (id) =>
        downloadArtifact(await deps.local(), deps.env.ARCHIVE, deps.agentId(), id),
      ),
      chatDiagnosticsExtension(deps.recordChat, deps.harness),
      defineExtension({
        name: 'kodama-identity',
        sections: [
          section('identity', async () => {
            const row = await agentRowByObjectName(
              managementDb(deps.env.MANAGEMENT_DB),
              deps.agentId(),
            )
            if (!row) return undefined
            return row.slug
              ? `Your current name is "${row.displayName}" (slug: ${row.slug}).`
              : `Your current name is "${row.displayName}".`
          }),
        ],
      }),
      defineExtension({
        name: 'kodama-status',
        tools: wrapToolsWithPermissions(
          statusTools(deps.env, deps.permissions).filter(
            (tool) => deps.workTools === undefined || deps.workTools.has(tool.name),
          ),
          deps.permissions,
        ),
      }),
      createWorkingMemoryExtension(
        deps.workingMemory(),
        deps.harness,
        deps.permissions,
        deps.workTools,
      ),
      toolGuardExtension(deps.refusal, deps.toolSettings, 'working', deps.onToolBlocked),
    ],
    deps.refusal,
    deps.credentials,
    deps.contactTool,
    async (tool, argument, context, maximum) =>
      executeWeb(
        await deps.local(),
        deps.web,
        await deps.harness(),
        deps.toolSettings,
        deps.scopedCredentials,
        deps.serial,
        deps.refusal,
        tool,
        argument,
        context,
        maximum,
        { agentId: deps.agentId(), recordChat: deps.recordChat, ...currentToolTrace() },
        (provider) => findProviderSearchModel(managementDb(deps.env.MANAGEMENT_DB), provider),
      ),
    (call, api, invocation) =>
      deps.serial(async () => {
        assertAllowed(deps.refusal)
        const settings = await deps.toolSettings()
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
        const local = await deps.local()
        if (call.operation === 'list') return JSON.stringify(readSchedules(local, call))
        await armScheduling(deps.storage)
        const result = await mutateSchedule(
          local,
          await deps.harness(),
          call,
          api,
          invocation,
          () => assertAllowed(deps.refusal),
          () => consumeMutationApproval(api),
          mutationResume(api),
        )
        await rearmScheduling(local, deps.storage)
        return JSON.stringify(result)
      }),
    (input, api, context, output) =>
      deps.executeCode(
        input,
        () =>
          deps.serial(async () => {
            assertAllowed(deps.refusal)
            const settings = await deps.toolSettings()
            if (
              !settings?.tools.includes('execute_code') ||
              settings.toolPolicy?.execute_code === 'deny'
            )
              throw new Error('code_disabled')
          }),
        context.abortSignal,
        output,
        () => {
          deps.assertToolAllowed()
          consumeMutationApproval(api)
        },
      ),
    async (call) => {
      await deps.harness()
      return deps.serial(async () => {
        assertAllowed(deps.refusal)
        const name = {
          create: 'create_artifact',
          read: 'read_artifact',
          list: 'list_artifacts',
          delete: 'delete_artifact',
        }[call.operation]
        const settings = await deps.toolSettings()
        if (!settings?.tools.includes(name) || settings.toolPolicy?.[name] === 'deny')
          throw new Error('artifacts_disabled')
        const local = await deps.local()
        if (call.operation === 'create') {
          const file = await uploadArtifact(
            local,
            deps.env.ARCHIVE,
            deps.agentId(),
            call.upload,
            (at) => deps.artifactWake(at),
          )
          await deps.onArtifactCreated?.(call.upload, file)
          return { text: JSON.stringify(file), artifacts: [file] }
        }
        if (call.operation === 'read') {
          const workspaceArtifact = await deps.readWorkspaceArtifact?.(call.artifactId)
          return {
            text: artifactReadResult(
              workspaceArtifact ??
                (await downloadArtifact(local, deps.env.ARCHIVE, deps.agentId(), call.artifactId)),
            ),
          }
        }
        if (call.operation === 'list') {
          const { operation: _operation, ...page } = call
          return { text: JSON.stringify(toolPage(readArtifacts(local, page))) }
        }
        await deleteArtifact(local, deps.env.ARCHIVE, deps.agentId(), call.artifactId, (at) =>
          deps.artifactWake(at),
        )
        return { text: JSON.stringify({ deleted: true }) }
      })
    },
    deps.registry,
    createMcpRegistrationCall(deps.env, deps.agentId(), deps.harness, deps.assertToolAllowed),
    (call, api, invocation) =>
      deps.serial(async () => {
        assertAllowed(deps.refusal)
        const settings = await deps.toolSettings()
        if (!settings?.tools.includes('send_outbox') || settings.toolPolicy?.send_outbox === 'deny')
          throw new Error('outbox_disabled')
        return sendAgentOutbox(
          await deps.local(),
          deps.storage,
          api,
          invocation,
          call,
          () => assertAllowed(deps.refusal),
          await deps.harness(),
        )
      }),
    deps.permissions,
    async (input, api) => {
      assertAllowed(deps.refusal)
      const settings = await deps.toolSettings()
      if (!settings?.tools.includes('create_agent') || settings.toolPolicy?.create_agent === 'deny')
        throw new Error('create_agent_disabled')
      return createAgentFromChat(
        deps.env,
        deps.agentId(),
        settings,
        input,
        String(api.taskId),
        approvedBinding(api),
        deps.assertToolAllowed,
        approvedAgentOverrides(),
      )
    },
    async (call, api) => {
      assertAllowed(deps.refusal)
      const settings = await deps.toolSettings()
      if (!settings?.tools.includes(call.tool) || settings.toolPolicy?.[call.tool] === 'deny')
        throw new Error(`${call.tool}_disabled`)
      return executeFleetTool(
        deps.env,
        deps.agentId(),
        call,
        String(api.taskId),
        approvedBinding(api),
        deps.assertToolAllowed,
        approvedSelection(api),
      )
    },
    async (call, api, context) => {
      assertAllowed(deps.refusal)
      const settings = await deps.toolSettings()
      if (!settings?.tools.includes(call.tool) || settings.toolPolicy?.[call.tool] === 'deny')
        throw new Error('workspace_discovery_disabled')
      const db = managementDb(deps.env.MANAGEMENT_DB)
      const agentId = deps.agentId()
      const authorize = async () => {
        const currentSettings = await deps.toolSettings()
        if (
          !currentSettings?.tools.includes(call.tool) ||
          currentSettings.toolPolicy?.[call.tool] === 'deny'
        )
          throw new Error('workspace_discovery_disabled')
        const authority = await activeMainAgent(db, agentId, Date.now())
        if (authority === undefined) throw new Error('workspace_discovery_forbidden')
        const provenance = await currentRunProvenance(await deps.harness(), context)
        if (provenance === undefined || provenance.entries.length === 0)
          throw new Error('workspace_discovery_forbidden')
        const origin = await mutationInputs(
          await deps.harness(),
          context,
          provenance.entries,
          mutationResume(api),
        )
        const inputs =
          origin?.map((entry) =>
            entry.kind === 'kodama.agent-message'
              ? { requestId: String(entry.id) }
              : operatorInput(entry),
          ) ?? []
        if (inputs.length === 0 || inputs.some((input) => input === undefined))
          throw new Error('workspace_discovery_forbidden')
        return {
          generation: authority.generation,
          submissionIds: provenance.submissionIds.join(','),
          requestIds: inputs.map((input) => input?.requestId ?? '').join(','),
        }
      }
      const initial = await authorize()
      const result =
        call.tool === 'discover_workspaces'
          ? await discoverWorkspaces(deps.env, db, call.input)
          : call.tool === 'workspace_overview'
            ? await workspaceOverview(deps.env, db, call.input.workspaceId)
            : await workspaceStatus(deps.env, db, call.input.workspaceId)
      const final = await authorize()
      if (
        final.generation !== initial.generation ||
        final.submissionIds !== initial.submissionIds ||
        final.requestIds !== initial.requestIds
      )
        throw new Error('workspace_discovery_forbidden')
      return JSON.stringify(result)
    },
    async (call, api, context) => {
      assertAllowed(deps.refusal)
      const settings = await deps.toolSettings()
      if (!settings?.tools.includes(call.tool) || settings.toolPolicy?.[call.tool] === 'deny')
        throw new Error('handoff_disabled')
      const db = managementDb(deps.env.MANAGEMENT_DB)
      const agentId = deps.agentId()
      const authorize = async () => {
        const currentSettings = await deps.toolSettings()
        if (
          !currentSettings?.tools.includes(call.tool) ||
          currentSettings.toolPolicy?.[call.tool] === 'deny'
        )
          throw new Error('handoff_disabled')
        const active = await activeMainAgent(db, agentId, Date.now())
        if (active === undefined) throw new Error('handoff_forbidden')
        const provenance = await currentRunProvenance(await deps.harness(), context)
        if (provenance === undefined || provenance.entries.length === 0)
          throw new Error('handoff_forbidden')
        const origin = await mutationInputs(
          await deps.harness(),
          context,
          provenance.entries,
          mutationResume(api),
        )
        const inputs = origin?.map((entry) => operatorInput(entry)) ?? []
        if (inputs.length === 0 || inputs.some((input) => input === undefined))
          throw new Error('handoff_forbidden')
        const last = inputs[inputs.length - 1]
        if (last === undefined) throw new Error('handoff_forbidden')
        const rewrites = inputs.flatMap((input) => input?.handoffRewrite ?? [])
        if (
          rewrites.length &&
          (call.tool === 'confirm_handoff' || rewrites.length !== 1 || !last.handoffRewrite)
        )
          throw new Error('handoff_confirmation_required')
        const sourceRequestId = last.requestId ?? provenance.submissionIds.join(',')
        const fingerprint = [
          active.generation,
          provenance.submissionIds.join(','),
          inputs.map((input) => input?.requestId ?? '').join(','),
          last.content,
        ].join('\n')
        return {
          fingerprint,
          authority: {
            sourceAgentId: agentId,
            sourceRequestId,
            sourceSubmissionIds: provenance.submissionIds.map(String),
            mainAgentId: active.agentId,
            mainGeneration: active.generation,
            sourceInputContent: last.content,
            ...(last.handoffRewrite && { rewrite: last.handoffRewrite }),
          },
        }
      }
      const initial = await authorize()
      const callInput: ManagementCall = {
        env: deps.env,
        db,
        models: createAgentModels(deps.credentials, openaiBaseUrl(deps.env)),
        source: 'operator',
        now: Date.now(),
      }
      const result =
        call.tool === 'propose_handoff'
          ? await proposeHandoff(
              { ...callInput, now: Date.now() },
              {
                sourceAgentId: initial.authority.sourceAgentId,
                sourceRequestId: initial.authority.sourceRequestId,
                sourceSubmissionIds: initial.authority.sourceSubmissionIds,
                mainAgentId: initial.authority.mainAgentId,
                mainGeneration: initial.authority.mainGeneration,
                ...(initial.authority.rewrite && { rewrite: initial.authority.rewrite }),
              },
              parseInput(HandoffProposalInputSchema, call.input),
            )
          : call.tool === 'confirm_handoff'
            ? await (() => {
                const request = parseInput(HandoffConfirmRequestSchema, {
                  ...(call.input.expectedRevision === undefined
                    ? {}
                    : { expectedRevision: call.input.expectedRevision }),
                  explicitInput: true,
                })
                return confirmHandoff(
                  callInput,
                  parseInput(HandoffKeySchema, call.input.handoffKey),
                  {
                    ...request,
                    authority: {
                      sourceAgentId: initial.authority.sourceAgentId,
                      sourceRequestId: initial.authority.sourceRequestId,
                      sourceInputContent: initial.authority.sourceInputContent,
                    },
                  },
                )
              })()
            : await handoffReceipts(
                db,
                initial.authority.sourceAgentId,
                initial.authority.sourceRequestId,
              )
      const final = await authorize()
      if (final.fingerprint !== initial.fingerprint) throw new Error('handoff_forbidden')
      return JSON.stringify(result)
    },
    deps.workTools,
    deps.outboxQuestionOnly === true,
  )
}

export async function resolveUsageAttribution(deps: {
  env: AgentEnv
  storage: DurableObjectStorage
  agentId: () => string
  harness: () => Promise<Harness>
}): Promise<UsageAttribution & { submissionIds?: readonly SubmissionId[] }> {
  const active = deps.storage.kv.get<UsageAttribution>(USAGE_CONTEXT_KEY)
  if (active?.jobId) return active
  const provenance = await currentRunProvenance(await deps.harness(), BACKGROUND_CONTEXT)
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
      chargedAgentId: deps.agentId(),
      actorKind: owner ? 'user' : peer ? 'agent' : 'system',
      submissionIds: provenance.submissionIds,
    }
  }
  if (active) return active
  const agent = await agentRowByObjectName(managementDb(deps.env.MANAGEMENT_DB), deps.agentId())
  if (!agent) throw new Error('Agent is not registered')
  return { chargedAgentId: agent.agentId, actorKind: 'system' }
}
