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
import { fileReaders, readArtifactFile } from '../tools/artifacts.ts'
import { createPdfReader, createScanReader } from '../tools/pdf/read.ts'
import type { createCodeExecutor } from '../tools/code/execute.ts'
import type { ContactAgent } from '../tools/contact.ts'
import { assertOpens } from '../tools/created-file.ts'
import { createOfficeReader } from '../tools/office/read.ts'
import { directConversation, executeWeb, type createWebState } from '../tools/web/execute.ts'
import {
  deleteArtifact,
  downloadArtifact,
  readArtifacts,
  uploadArtifact,
} from './artifacts.service.ts'
import { createAgentOptions } from './config.ts'
import { checkAgentFromChat, createAgentFromChat } from './create-agent.service.ts'
import { isFleetMutationTool } from '../tools/fleet.ts'
import { checkFleetMutation, executeFleetTool } from './fleet.service.ts'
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
import { artifactRow } from './local-db/artifacts.repository.ts'
import { getReservation } from './local-db/scheduled-tasks.repository.ts'
import { shortTitle } from '../lib/tool-output.ts'
import { attachmentExtension } from './runtime/attachments.ts'
import { backgroundContextExtension } from './runtime/background-context.ts'
import { chatDiagnosticsExtension } from './runtime/diagnostics.ts'
import { currentRunProvenance } from './runtime/inputs.ts'
import { assertAllowed, toolGuardExtension, type Refusal } from './runtime/restrictions.ts'
import { unansweredExtension } from './runtime/unanswered.ts'
import { USAGE_CONTEXT_KEY } from './runtime/usage.ts'
import { timezoneSection, userTimezone } from './runtime/user-timezone.ts'
import {
  armScheduling,
  mutateSchedule,
  readSchedules,
  rearmScheduling,
} from './scheduling/scheduling.service.ts'

function settingsSection(canPropose = false): string {
  const own =
    'Your own instructions, name, model and tools are settings that only the user can change. Asking an agent to change its instructions changes nothing, even if it replies that it did.'
  const others = canPropose
    ? 'When the user asks to change another agent, call inspect_agent and then update_agent_config; the user approves the change on a card, except a rename whose current and new names they wrote themselves, which applies at once. Report it as made only after the tool confirms it. You cannot change yourself or the model of another agent.'
    : 'You cannot change another agent either. If the user wants you to propose such changes, they can turn on 「他のエージェントの点検・改善」 for you under 「できること」.'
  return `${own} ${others} When asked for a change you cannot make, do not contact the agent and do not claim it was made: say that you cannot make it, give the exact wording to add, and tell the user where to put it: 設定 → エージェント → the agent → 「エージェントへの指示」. For a lasting preference about your own answers, use remember.`
}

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

async function ownSubject(
  deps: Pick<PermissionWiringDeps, 'env' | 'local'>,
  toolName: string,
  args: unknown,
): Promise<string | undefined> {
  if (typeof args !== 'object' || args === null) return undefined
  if (toolName === 'cancel_scheduled_task' || toolName === 'update_scheduled_task') {
    if (!('task_id' in args) || typeof args.task_id !== 'string') return undefined
    const task = getReservation(await deps.local(), args.task_id)
    if (!task) return '対象の予約が見つかりません。'
    const verb =
      toolName === 'cancel_scheduled_task'
        ? '取り消します'
        : 'action' in args && args.action === 'pause'
          ? '一時停止します'
          : 'action' in args && args.action === 'resume'
            ? '再開します'
            : '変更します'
    return `予約「${shortTitle(task.instruction)}」を${verb}。`
  }
  if (toolName === 'read_artifact' || toolName === 'delete_artifact') {
    if (!('artifactId' in args) || typeof args.artifactId !== 'string') return undefined
    const file = artifactRow(await deps.local(), args.artifactId)
    if (!file) return '対象のファイルが見つかりません。'
    return `「${file.filename}」を${toolName === 'delete_artifact' ? '削除します' : '読み込みます'}。`
  }
  if (toolName === 'read_agent_transcript') {
    if (!('target' in args) || typeof args.target !== 'string') return undefined
    const target = await resolveAgentRef(managementDb(deps.env.MANAGEMENT_DB), args.target)
    return `「${target.displayName}」の会話を確認します。`
  }
  return undefined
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
              ? `${target.displayName} の設定・スキル一覧・定期実行を確認`
              : `「${target.displayName}」に依頼します。`,
        }
      }
      const subject = await ownSubject(deps, toolName, args)
      if (subject) return { binding: '', detail: subject }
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
  displayName: () => Promise<string | undefined>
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
  contactTool: ContactAgent
  permissions: PermissionDeps
}

export function buildAgentHarnessOptions(deps: AgentHarnessDeps): HarnessOptions {
  return createAgentOptions(
    deps.env,
    [
      deps.mcpExtension,
      backgroundContextExtension(deps.harness, deps.local),
      attachmentExtension(
        async (id) => downloadArtifact(await deps.local(), deps.env.ARCHIVE, deps.agentId(), id),
        createScanReader(deps.env.CODE_LOADER, deps.agentId()),
        deps.harness,
      ),
      unansweredExtension(deps.harness),
      chatDiagnosticsExtension(deps.recordChat, deps.harness),
      defineExtension({
        name: 'kodama-identity',
        sections: [
          section('identity', async () => {
            const name = await deps.displayName()
            return name === undefined ? undefined : `Your current name is ${JSON.stringify(name)}.`
          }),
          section('time-zone', async () => timezoneSection(deps.storage, devClockNowMs(deps.env))),
          section('settings', async () =>
            settingsSection((await deps.toolSettings())?.tools.includes('update_agent_config')),
          ),
        ],
      }),
      defineExtension({
        name: 'kodama-status',
        tools: wrapToolsWithPermissions(statusTools(deps.env, deps.permissions), deps.permissions),
      }),
      createWorkingMemoryExtension(deps.workingMemory(), deps.harness, deps.permissions),
      toolGuardExtension(deps.refusal, deps.toolSettings, 'working'),
    ],
    deps.refusal,
    deps.credentials,
    deps.contactTool,
    async (tool, argument, context, maximum) =>
      executeWeb(
        await deps.local(),
        deps.web,
        directConversation(await deps.harness()),
        deps.toolSettings,
        deps.scopedCredentials,
        deps.serial,
        deps.refusal,
        createPdfReader(deps.env.CODE_LOADER, deps.agentId()),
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
        if (call.operation === 'list')
          return JSON.stringify(readSchedules(local, call, userTimezone(deps.storage)))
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
          userTimezone(deps.storage),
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
    async (call, signal) => {
      await deps.harness()
      const result = await deps.serial(async () => {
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
          await assertOpens(
            call.upload,
            createOfficeReader(deps.env.CODE_LOADER, deps.agentId()),
            signal,
          )
          const file = await uploadArtifact(
            local,
            deps.env.ARCHIVE,
            deps.agentId(),
            call.upload,
            (at) => deps.artifactWake(at),
          )
          return { text: JSON.stringify(file), artifacts: [file] }
        }
        if (call.operation === 'read')
          return downloadArtifact(local, deps.env.ARCHIVE, deps.agentId(), call.artifactId)
        if (call.operation === 'list') {
          const { operation: _operation, ...page } = call
          return { text: JSON.stringify(toolPage(readArtifacts(local, page))) }
        }
        await deleteArtifact(local, deps.env.ARCHIVE, deps.agentId(), call.artifactId, (at) =>
          deps.artifactWake(at),
        )
        return { text: JSON.stringify({ deleted: true }) }
      })
      if ('text' in result) return result
      const text = await readArtifactFile(
        result,
        fileReaders(deps.env.CODE_LOADER, deps.agentId()),
        call.operation === 'read' ? call.offset : undefined,
        signal,
      )
      return { text }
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
        userTimezone(deps.storage),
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
        userTimezone(deps.storage),
      )
    },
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
