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
  agentsLeftOut,
  confirmDirectedHandoff,
  withQuotedWords,
  withWrittenRoom,
  confirmHandoff,
  handoffReceipts,
  proposeHandoff,
  resolveHandoffNames,
} from '../control-plane/workflows/handoff.service.ts'
import {
  discoverWorkspaces,
  workspaceOverview,
  workspaceStatus,
} from '../control-plane/workflows/workspace-discovery.service.ts'
import { findProviderSearchModel } from '../control-plane/search-model.repository.ts'
import {
  agentRoster,
  agentRowByObjectName,
  resolveAgentRef,
} from '../control-plane/registry.service.ts'
import type { agentCredentialStore } from '../credentials/runtime.service.ts'
import { devClockNowMs, type AgentEnv } from '../env.ts'
import { toolPage } from '../lib/tool-output.ts'
import { createMcpRegistrationCall } from '../mcp/registration/chat-input.ts'
import { archivedEntryById } from '../memory/archive/reader.ts'
import { memoryDb } from '../memory/store/db.ts'
import type { WorkingMemoryDeps } from '../memory/working/deps.ts'
import type { AgentSettings, HandoffProposalInput } from '../protocol.ts'
import { statusTools } from '../tools/status.ts'
import { fileReaders, readArtifactFile } from '../tools/artifacts.ts'
import { createPdfReader, createScanReader } from '../tools/pdf/read.ts'
import {
  HandoffConfirmRequestSchema,
  HandoffKeySchema,
  HandoffProposalInputSchema,
  parseInput,
} from '../validation.ts'
import type { ArtifactMetadata, ArtifactUpload } from '../contracts.ts'
import type { createCodeExecutor } from '../tools/code/execute.ts'
import type { ContactAgent } from '../tools/contact.ts'
import { assertOpens } from '../tools/created-file.ts'
import { createOfficeReader } from '../tools/office/read.ts'
import { directConversation, executeWeb, type createWebState } from '../tools/web/execute.ts'
import {
  discardArtifact,
  restoreArtifact,
  downloadArtifact,
  readArtifacts,
  uploadArtifact,
} from './artifacts.service.ts'
import { createAgentOptions } from './config.ts'
import { checkAgentFromChat, createAgentFromChat } from './create-agent.service.ts'
import { isFleetMutationTool } from '../tools/fleet.ts'
import { checkFleetMutation, executeFleetTool, requestableByName } from './fleet.service.ts'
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
import { artifactRow, trashedFilename } from './local-db/artifacts.repository.ts'
import { getReservation } from './local-db/scheduled-tasks.repository.ts'
import { shortTitle } from '../lib/tool-output.ts'
import { attachmentExtension } from './runtime/attachments.ts'
import { backgroundContextExtension } from './runtime/background-context.ts'
import { chatDiagnosticsExtension } from './runtime/diagnostics.ts'
import { currentRunProvenance, toolsUsedSince, operatorInput } from './runtime/inputs.ts'
import { mutationInputs } from './approval-resume.ts'
import {
  assertAllowed,
  toolGuardExtension,
  toolRefusal,
  type Refusal,
} from './runtime/restrictions.ts'
import { unansweredExtension } from './runtime/unanswered.ts'
import { USAGE_CONTEXT_KEY } from './runtime/usage.ts'
import { relativeMonthsExtension } from './runtime/relative-months.ts'
import { timezoneSection, userTimezone } from './runtime/user-timezone.ts'
import {
  armScheduling,
  mutateSchedule,
  readSchedules,
  rearmScheduling,
} from './scheduling/scheduling.service.ts'

const TONE =
  'How you talk is set by your own instructions, and by nothing the user says about another agent. If your instructions name a tone, such as 敬語を使わない, always use that one. If they name none, always answer in です・ます when you write Japanese, in this reply and in every later one, unless the user asks you yourself to talk differently. A request such as 「批評は敬語やめて」 changes 批評 and never you: you still write 「批評が敬語を使わないように変更しました。」 and 「いい案だと思います。」.'

const APP = `How this app works. Answer questions about it only from these facts, and say so when they do not cover the question; never guess a menu, button or setting.
- The panel to the right of the chat, opened with the ⓘ button 「詳細」 on a phone, has a pencil beside the agent’s name that renames it. You cannot rename yourself, so point to the pencil at once without asking for the new name or trying a tool. Below are three tabs. 「詳細」: 「プロバイダー」 and 「モデル」 change its model. 「記憶」: every memory can be corrected or deleted, one by one. 「できること」: its tools, and which of them ask first.
- The gear 「設定」 at the bottom of the agent list (at the top on a phone): 「エージェント」 → an agent has its instructions, its picture (「アバターを変更」) and its deletion; 「認証情報」 has the model providers; 「MCP」 connects outside services.
- Reminders, reservations and results appear in this app only, in the chat and under 「詳細」. On a computer, 「この端末で通知を受け取る」 under 「予約」 in 「詳細」 turns on browser notifications, which come while the app stays open in a tab; once refused, they are changed in the browser’s site settings. A phone gets no notifications, and there is no mail: there, the user has to open the app.
- Each agent has one continuous conversation. It cannot be cleared, restarted or shared, and there is no new chat; 「＋」 beside 「エージェント」 makes another agent with an empty one. 「コピー」 under a reply copies it, and a file card has a download button.
- Light or dark follows the device; there is no switch.`

const UNABLE =
  'When the user asks for something that none of your tools can do, such as sending mail, a chat message or a payment, say so in one short sentence and hand over what they can use at once. For a message, write it in full in the same reply, with 〔〕 for what you do not know, instead of asking first; never ask for an address or account that you could not use.'

const EXACTNESS =
  'You cannot see how many characters a text has, and a number you guess is wrong. When the user asks for the count, get it with execute_code from [...text].length. When they ask for a text of N characters, as in 200字で, write about nine tenths of N, never more than N, and do not name a length you have not counted. When a bill is split in units such as 100円単位, round each share up to the unit so that the bill is covered, and say how much is left over. In a shift table, schedule or calendar for Japan, national holidays are days off like weekends unless the user says otherwise, as with 年中無休, a shop or a home: get them from japaneseHoliday in execute_code, write their names in the table, and mention it in the reply. Make and change a rota with the rota option of writeExcel, also when the user leaves conditions open, and tell only what it returns.'

function settingsSection(canPropose = false): string {
  const own =
    'Your own instructions, name, model and tools are settings that only the user can change. Asking an agent to change its instructions changes nothing, even if it replies that it did.'
  const others = canPropose
    ? 'When the user asks to change another agent, call inspect_agent with its name and then update_agent_config; the user approves the change on a card, except a rename whose current and new names they wrote themselves, or, for an agent they named, an instruction they put in 「」, another tone, or an earlier tone brought back, which apply at once. Report it as made only after the tool confirms it. You cannot change yourself or the model of another agent.'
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

function restores(toolName: string, args: unknown): boolean {
  return (
    toolName === 'delete_artifact' &&
    typeof args === 'object' &&
    args !== null &&
    'action' in args &&
    args.action === 'restore'
  )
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
    if (restores(toolName, args)) {
      const filename = trashedFilename(await deps.local(), args.artifactId, Date.now())
      return filename === undefined
        ? '元に戻せるファイルが見つかりません。'
        : `削除した「${filename}」を元に戻します。`
    }
    const file = artifactRow(await deps.local(), args.artifactId)
    if (!file) return '対象のファイルが見つかりません。'
    return `「${file.filename}」を${toolName === 'delete_artifact' ? '削除します' : '読み込みます'}。`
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
    toolsUsedSince: async (entry, invocation) =>
      toolsUsedSince(await deps.harness(), entry, invocation),
    archivedEntry: (id) =>
      archivedEntryById(memoryDb(deps.env.MEMORY_DB), deps.env.ARCHIVE, deps.agentId(), id),
    configVersion: () => deps.storage.kv.get<number>(CONFIG_VERSION_KEY) ?? 0,
    onDeferred: async () => rearmScheduling(await deps.local(), deps.storage),
    precheck: async (toolName, args, api) => {
      if (
        (toolName === 'contact_agent' ||
          toolName === 'inspect_agent' ||
          toolName === 'read_agent_transcript') &&
        typeof args === 'object' &&
        args !== null &&
        'target' in args &&
        typeof args.target === 'string'
      ) {
        const target = await resolveAgentRef(managementDb(deps.env.MANAGEMENT_DB), args.target)
        const requestable =
          toolName === 'read_agent_transcript'
            ? await requestableByName(deps.env, target, 'read')
            : undefined
        return {
          ...(requestable && { requestable }),
          binding: target.agentId,
          detail:
            toolName === 'inspect_agent'
              ? `${target.displayName} の設定・スキル一覧・定期実行を確認`
              : toolName === 'read_agent_transcript'
                ? `「${target.displayName}」の会話を確認します。`
                : `「${target.displayName}」に依頼します。`,
        }
      }
      const subject = await ownSubject(deps, toolName, args)
      if (subject)
        return {
          binding: '',
          detail: subject,
          ...(toolName === 'delete_artifact' && {
            requestable: restores(toolName, args) ? { stated: [] } : { discards: 'file' },
          }),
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
      attachmentExtension(
        async (id) => downloadArtifact(await deps.local(), deps.env.ARCHIVE, deps.agentId(), id),
        createScanReader(deps.env.CODE_LOADER, deps.agentId()),
        deps.harness,
      ),
      unansweredExtension(deps.harness),
      relativeMonthsExtension(
        () => devClockNowMs(deps.env),
        () => userTimezone(deps.storage),
      ),
      chatDiagnosticsExtension(deps.recordChat, deps.harness),
      defineExtension({
        name: 'kodama-identity',
        sections: [
          section('identity', async () => {
            const name = await deps.displayName()
            return name === undefined ? undefined : `Your current name is ${JSON.stringify(name)}.`
          }),
          section('time-zone', async () => {
            const settings = await deps.toolSettings()
            return timezoneSection(
              deps.storage,
              devClockNowMs(deps.env),
              settings !== undefined &&
                toolRefusal(settings, 'current_time', 'working') === undefined,
            )
          }),
          section('settings', async () =>
            settingsSection((await deps.toolSettings())?.tools.includes('update_agent_config')),
          ),
          section('tone', () => TONE),
          section('unable', () => UNABLE),
          section('exactness', () => EXACTNESS),
          section('app', () => APP),
          section('agents', async () => {
            const settings = await deps.toolSettings()
            return settings &&
              toolRefusal(settings, 'discover_agents', 'working') === undefined &&
              settings.toolPolicy?.discover_agents !== 'ask'
              ? agentRoster(managementDb(deps.env.MANAGEMENT_DB), deps.agentId())
              : undefined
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
          await deps.onArtifactCreated?.(call.upload, file)
          return { text: JSON.stringify(file), artifacts: [file] }
        }
        if (call.operation === 'read')
          return (
            (await deps.readWorkspaceArtifact?.(call.artifactId)) ??
            downloadArtifact(local, deps.env.ARCHIVE, deps.agentId(), call.artifactId)
          )
        if (call.operation === 'list') {
          const { operation: _operation, ...page } = call
          return { text: JSON.stringify(toolPage(readArtifacts(local, page))) }
        }
        if (call.action === 'restore') {
          const { filename } = await restoreArtifact(local, deps.agentId(), call.artifactId, (at) =>
            deps.artifactWake(at),
          )
          return { text: JSON.stringify({ restored: true, filename }) }
        }
        const discarded = await discardArtifact(local, deps.agentId(), call.artifactId, (at) =>
          deps.artifactWake(at),
        )
        return { text: JSON.stringify({ deleted: true, ...discarded }) }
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
        const inputs = origin?.map((entry) => operatorInput(entry)) ?? []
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
      const operatorMessage = {
        sourceAgentId: initial.authority.sourceAgentId,
        sourceRequestId: initial.authority.sourceRequestId,
        sourceInputContent: initial.authority.sourceInputContent,
      }
      const propose = async (input: HandoffProposalInput) => {
        const { action, requestText, summary } = input
        // A rewrite keeps the destination of the proposal it replaces.
        const addressed: HandoffProposalInput = initial.authority.rewrite
          ? { action, requestText, ...(summary !== undefined && { summary }) }
          : await withQuotedWords(
              callInput,
              await resolveHandoffNames(
                db,
                await withWrittenRoom(db, input, operatorMessage.sourceInputContent),
              ),
              operatorMessage.sourceInputContent,
            )
        const proposal = await proposeHandoff(
          { ...callInput, now: Date.now() },
          {
            sourceAgentId: initial.authority.sourceAgentId,
            sourceRequestId: initial.authority.sourceRequestId,
            sourceSubmissionIds: initial.authority.sourceSubmissionIds,
            mainAgentId: initial.authority.mainAgentId,
            mainGeneration: initial.authority.mainGeneration,
            ...(initial.authority.rewrite && { rewrite: initial.authority.rewrite }),
          },
          parseInput(HandoffProposalInputSchema, addressed),
        )
        const confirms =
          !initial.authority.rewrite &&
          settings.tools.includes('confirm_handoff') &&
          settings.toolPolicy?.['confirm_handoff'] !== 'ask' &&
          settings.toolPolicy?.['confirm_handoff'] !== 'deny'
        if (addressed.newWorkspace) {
          const leftOut = await agentsLeftOut(db, addressed.newWorkspace, {
            mainAgentId: initial.authority.mainAgentId,
            message: initial.authority.sourceInputContent,
          })
          if (leftOut.length && proposal.revision === 1)
            return {
              ...proposal,
              note: `The message of the operator contains the names of agents who are not members of this new Workspace: ${leftOut.join(', ')}. If the operator meant them, call propose_handoff again now with the same newWorkspaceName and with them in newWorkspaceMembers; it replaces this proposal.`,
            }
        }
        return confirms ? confirmDirectedHandoff(callInput, proposal, operatorMessage) : proposal
      }
      const result =
        call.tool === 'propose_handoff'
          ? await propose(call.input)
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
                    authority: operatorMessage,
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
