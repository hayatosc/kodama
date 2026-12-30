import { command, getRequestEvent, query } from '$app/server'
import {
  AttachmentFilename,
  AttachmentIds,
  decodeAgentEvent,
  HandoffRewriteSchema,
  MAX_ATTACHMENT_BYTES,
} from '@kodama/agents/events'
import * as v from 'valibot'
import { AvatarChoiceSchema, isReadable } from '#entities/agent/index.js'
import { MessageContent, WORKSPACE_INSTRUCTIONS_MAX_LENGTH } from '#shared/config/message-limit.js'
import { McpServerSchema } from '#shared/lib/mcp.js'
import { agentService } from '#shared/server/agent-service.server.js'
import { attempt, rejectWith } from '#shared/server/attempt.server.js'
import { readSnapshot } from '#shared/server/events.server.js'
import { applyEdit } from '../model/connect.js'
import { MAX_TRACKED_FILES } from '../model/deleted-files.js'
import { openingTranscriptOf } from '../model/opening.js'
import type { AgentServiceRpc } from '#shared/api/agent-service.js'
import type { AgentEvent, HistoryPage, MemoryView } from '@kodama/agents/protocol'

const service = (): AgentServiceRpc => agentService()

const AgentId = v.pipe(v.string(), v.uuid())
const WorkspaceId = v.pipe(v.string(), v.uuid())
const RequestId = v.pipe(v.string(), v.minLength(1), v.maxLength(128), v.regex(/^[A-Za-z0-9_-]+$/))
const WorkspaceName = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100))
const WorkspaceInstructions = v.pipe(v.string(), v.maxLength(WORKSPACE_INSTRUCTIONS_MAX_LENGTH))
const WorkspaceParticipation = v.picklist(['proactive', 'normal', 'quiet', 'mentioned'])
const WorkspaceMemberIds = v.pipe(
  v.array(AgentId),
  v.minLength(1),
  v.maxLength(50),
  v.check((ids) => new Set(ids).size === ids.length),
)

export const workspace = query(async () => {
  const rpc = service()
  const [agents, workspaces] = await attempt(() =>
    Promise.all([rpc.listAgents(), rpc.listWorkspaces()]),
  )
  return { agents, workspaces, operator: getRequestEvent().locals.operator }
})

export const unreadCounts = query(async () => {
  const { agents } = await workspace()
  const rpc = service()
  const notifications = Object.fromEntries(
    await Promise.all(
      agents
        .filter((agent) => agent.kind === 'working' && isReadable(agent.status))
        .map(async (agent) => {
          try {
            return [agent.agentId, await rpc.notificationSummary(agent.agentId)] as const
          } catch {
            return [agent.agentId, null] as const
          }
        }),
    ),
  )
  const unread = Object.fromEntries(
    Object.entries(notifications).map(([id, value]) => [id, value?.unread ?? null] as const),
  )
  const waiting = Object.keys(notifications).filter((id) => notifications[id]?.awaitingReply)
  return { unread, waiting }
})

export const waitingWorkspaces = query(() => attempt(() => service().waitingWorkspaces()))

export const missingSeedProviders = query(async () => {
  const rpc = service()
  const [needed, registered, models] = await Promise.all([
    rpc.seedProviders(),
    rpc.listCredentials(),
    rpc.catalog(),
  ])
  const active = new Set(
    registered
      .filter((credential) => credential.status === 'active')
      .map((credential) => credential.provider),
  )
  const missing = needed.filter((provider) => !active.has(provider))
  // A connected provider can stand in for the preferred default. With none, the
  // empty state asks for any provider instead of naming OpenAI.
  if (missing.length === 0 || models.models.length > 0) return []
  return ['any']
})

export const createFirstAgent = command(async () => {
  await attempt(() => service().seed())
  void workspace().refresh()
})

export const catalog = query(() => attempt(() => service().catalog()))

export const agentState = query(AgentId, async (agentId) => {
  const { status, desiredVersion, appliedVersion } = await attempt(() =>
    service().getAgent(agentId),
  )
  return { status, desiredVersion, appliedVersion }
})

export const agentDetails = query(AgentId, async (agentId) => {
  const rpc = service()
  const config = await attempt(() => rpc.getConfig(agentId))
  const servers = config.settings.mcp?.length
    ? v.parse(v.array(McpServerSchema), await rpc.mcpManage({ operation: 'list' }))
    : []
  return { config, mcpServers: servers.map(({ serverId, name }) => ({ serverId, name })) }
})

export const openingTranscript = query(AgentId, async (agentId) =>
  openingTranscriptOf(
    await attempt(async () => readSnapshot(await service().subscribe(agentId))),
    Date.now(),
  ),
)

export const memoryReports = query(() => attempt(() => service().memoryReports()))

type EntryRecord = Extract<AgentEvent, { type: 'entry_appended' }>['entry']

function entryOf(data: string): EntryRecord[] {
  const event = decodeAgentEvent(data)
  return event?.type === 'entry_appended' ? [event.entry] : []
}

export const agentHistory = query(
  v.object({
    agentId: AgentId,
    before: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
    pages: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(40)),
  }),
  async ({ agentId, before, pages }) => {
    const rpc = service()
    const pagesRead: EntryRecord[][] = []
    let next: number | undefined = before
    for (let page = 0; page < pages && next !== undefined; page++) {
      const cursor: number = next
      const read: HistoryPage = await attempt(() => rpc.history(agentId, { before: cursor }))
      pagesRead.unshift(read.events.flatMap(entryOf))
      next = read.nextBefore
    }
    return { entries: pagesRead.flat(), more: next !== undefined }
  },
)

const MEMORY_PAGE = 50

export const agentMemories = query(
  v.object({
    agentId: AgentId,
    pages: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(40)),
  }),
  async ({ agentId, pages }) => {
    const rpc = service()
    const memories: MemoryView[] = []
    let before: string | undefined
    for (let page = 0; page < pages; page++) {
      const next = await attempt(() =>
        rpc.memories(agentId, { limit: MEMORY_PAGE, ...(before && { before }) }),
      )
      memories.push(...next.memories)
      before = next.nextBefore
      if (!before) break
    }
    return { memories, moreMemories: Boolean(before) }
  },
)

export const reviseMemory = command(
  v.object({
    agentId: AgentId,
    memoryId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
    content: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(2_000)),
    expected: v.pipe(v.string(), v.maxLength(2_000)),
  }),
  ({ agentId, ...request }) => attempt(() => service().reviseMemory(agentId, request)),
)

export const forgetMemory = command(
  v.object({ agentId: AgentId, memoryId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)) }),
  ({ agentId, memoryId }) => attempt(() => service().forgetMemory(agentId, memoryId)),
)

export const agentOperations = query(AgentId, async (agentId) => {
  const rpc = service()
  const [reservations, notifications, progress] = await Promise.all([
    rpc.scheduledTasks(agentId, { state: 'open' }),
    rpc.notifications(agentId, { limit: 30 }),
    rpc.taskProgress(agentId),
  ])
  return {
    tasks: reservations.tasks,
    progress,
    notifications: notifications.notifications,
  }
})

export const manageReservation = command(
  v.object({
    agentId: AgentId,
    taskId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
    operation: v.picklist(['pause', 'resume', 'cancel']),
  }),
  async ({ agentId, ...request }) => {
    try {
      return await attempt(() => service().manageScheduledTask(agentId, request))
    } finally {
      void agentOperations(agentId).refresh()
    }
  },
)

export const readNotifications = command(AgentId, async (agentId) => {
  await attempt(() => service().markAllNotificationsRead(agentId))
  void unreadCounts().refresh()
  void agentOperations(agentId).refresh()
})

export const agentApprovals = query(
  v.object({ agentId: AgentId, cursor: v.optional(v.pipe(v.string(), v.uuid())) }),
  ({ agentId, cursor }) =>
    attempt(() => service().pendingApprovals(agentId, cursor ? { cursor } : {})),
)

export const downloadArtifact = command(
  v.object({ agentId: AgentId, artifactId: v.pipe(v.string(), v.uuid()) }),
  async ({ agentId, artifactId }) => {
    try {
      return (await service().downloadArtifact(agentId, artifactId)).bytes
    } catch (error) {
      if (error instanceof Error && error.message === 'artifact_unavailable') return null
      throw error
    }
  },
)

export const filesAvailability = query(
  v.object({
    agentId: AgentId,
    artifactIds: v.pipe(
      v.array(v.pipe(v.string(), v.uuid())),
      v.minLength(1),
      v.maxLength(MAX_TRACKED_FILES),
    ),
    lastStep: v.pipe(v.string(), v.maxLength(255)),
  }),
  ({ agentId, artifactIds }) =>
    attempt(() => service().artifactsAvailability(agentId, artifactIds)),
)

export const restoreFile = command(
  v.object({ agentId: AgentId, artifactId: v.pipe(v.string(), v.uuid()) }),
  ({ agentId, artifactId }) => attempt(() => service().restoreArtifact(agentId, artifactId)),
)

export const previewOffice = command(
  v.object({ agentId: AgentId, artifactId: v.pipe(v.string(), v.uuid()) }),
  ({ agentId, artifactId }) => attempt(() => service().previewOffice(agentId, artifactId)),
)

export const uploadAttachment = command(
  v.object({
    agentId: AgentId,
    filename: AttachmentFilename,
    mediaType: v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
    bytes: v.pipe(
      v.instance(Uint8Array),
      v.check((bytes) => bytes.byteLength <= MAX_ATTACHMENT_BYTES),
    ),
  }),
  async ({ agentId, ...file }) => {
    const { artifactId, filename, size } = await attempt(() =>
      service().uploadArtifact(agentId, file),
    )
    return { artifactId, filename, size }
  },
)

export const sendInput = command(
  v.pipe(
    v.object({
      agentId: AgentId,
      requestId: v.pipe(v.string(), v.uuid()),
      content: v.union([MessageContent, v.literal('')]),
      attachmentIds: v.optional(AttachmentIds),
      handoffRewrite: v.optional(HandoffRewriteSchema),
      whenBusy: v.picklist(['steer', 'followUp']),
      timezone: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
      expectedVersion: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
    }),
    v.check(({ content, attachmentIds }) => content !== '' || attachmentIds !== undefined),
  ),
  async ({ agentId, ...message }) => {
    try {
      // Older Workers silently discard unknown fields on sendMessage.
      if (message.handoffRewrite)
        return await service().sendHandoffRewrite(agentId, {
          ...message,
          handoffRewrite: message.handoffRewrite,
        })
      if (message.attachmentIds)
        return await service().sendAttachedMessage(agentId, {
          ...message,
          attachmentIds: message.attachmentIds,
        })
      return await service().sendMessage(agentId, message)
    } catch (error) {
      if (error instanceof Error && error.message === 'stale_message_settings')
        return 'stale' as const
      const unavailable =
        error instanceof Error && /^attachment_unavailable:(.+)$/.exec(error.message)?.[1]
      if (unavailable) return { unavailable: unavailable.split(',') }
      rejectWith(error)
    }
  },
)

export const wasWithdrawn = command(
  v.object({ agentId: AgentId, requestId: v.pipe(v.string(), v.uuid()) }),
  async ({ agentId, requestId }) => {
    const submission = (await service().submission(agentId, requestId))?.submission
    return (
      submission?.status === 'unanswered' &&
      submission.reason === 'aborted' &&
      submission.entryId === undefined
    )
  },
)

export const cancelRun = command(AgentId, async (agentId) => {
  await attempt(() => service().cancel(agentId))
})

export const resolveApproval = command(
  v.object({
    agentId: AgentId,
    approvalId: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
    decision: v.picklist(['approve', 'deny']),
    selected: v.optional(v.array(v.number())),
    scope: v.optional(v.picklist(['once', 'session', 'always'])),
    agentPermissions: v.optional(v.picklist(['standard', 'ask', 'web'])),
    agentAvatar: v.optional(AvatarChoiceSchema),
  }),
  async ({ agentId, ...request }) => {
    try {
      const result = await service().resolveDeferredCall(agentId, request)
      void agentApprovals({ agentId }).refresh()
      return result
    } catch (error) {
      if (error instanceof Error) {
        if (
          error.message === 'approval_not_pending:approved' ||
          error.message === 'approval_not_pending:consumed'
        )
          return { state: 'approved' as const }
        if (error.message === 'approval_not_pending:denied') return { state: 'denied' as const }
      }
      rejectWith(error)
    }
  },
)

const ToolPolicySchema = v.picklist(['allow', 'ask', 'auto', 'deny'])

export const saveSettings = command(
  v.object({
    agentId: AgentId,
    requestId: v.pipe(v.string(), v.uuid()),
    expectedVersion: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
    provider: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
    modelId: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
    tools: v.pipe(
      v.array(
        v.object({
          name: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
          enabled: v.boolean(),
          policy: ToolPolicySchema,
          locked: v.optional(v.boolean()),
          writeConfirmation: v.optional(v.picklist(['auto', 'ask', 'mixed'])),
        }),
      ),
      v.maxLength(256),
    ),
  }),
  async ({ agentId, requestId, expectedVersion, ...edit }) => {
    const rpc = service()
    const [base] = await rpc.configHistory(agentId, { before: expectedVersion + 1, limit: 1 })
    if (base?.version !== expectedVersion) return 'conflict' as const
    try {
      return await rpc.updateConfig(agentId, {
        requestId,
        expectedVersion,
        settings: applyEdit(base.settings, edit),
        comment: 'UI: model and tools',
      })
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('version_conflict:'))
        return 'conflict' as const
      if (error instanceof Error && error.message.startsWith('mcp_assignment_invalid:'))
        return 'invalid-assignment' as const
      if (error instanceof TypeError && (await rpc.getConfig(agentId)).version === expectedVersion)
        return 'rejected' as const
      rejectWith(error)
    }
  },
)

export const createWorkspace = command(
  v.object({
    requestId: RequestId,
    name: WorkspaceName,
    instructions: v.optional(WorkspaceInstructions),
    memberIds: WorkspaceMemberIds,
  }),
  async (input) =>
    attempt(async () => {
      const created = await service().createWorkspace(input)
      void workspace().refresh()
      return created
    }),
)

export const updateWorkspace = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    name: v.optional(WorkspaceName),
    instructions: v.optional(WorkspaceInstructions),
  }),
  async ({ workspaceId, ...change }) =>
    attempt(async () => {
      const updated = await service().updateWorkspace(workspaceId, change)
      void workspace().refresh()
      return updated
    }),
)

export const changeWorkspaceMembers = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    memberIds: WorkspaceMemberIds,
    expectedMemberIds: v.optional(WorkspaceMemberIds),
  }),
  async ({ workspaceId, ...change }) =>
    attempt(async () => {
      const updated = await service().changeWorkspaceMembers(workspaceId, change)
      void workspace().refresh()
      return updated
    }),
)

export const archiveWorkspace = command(
  v.object({ workspaceId: WorkspaceId, requestId: RequestId }),
  async ({ workspaceId, requestId }) =>
    attempt(async () => {
      const archived = await service().archiveWorkspace(workspaceId, { requestId })
      void workspace().refresh()
      return archived
    }),
)

export const restoreWorkspace = command(
  v.object({ workspaceId: WorkspaceId, requestId: RequestId }),
  async ({ workspaceId, requestId }) =>
    attempt(async () => {
      const restored = await service().restoreWorkspace(workspaceId, { requestId })
      void workspace().refresh()
      return restored
    }),
)

export const sendWorkspaceMessage = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    content: v.union([MessageContent, v.literal('')]),
    mentions: v.optional(v.array(AgentId)),
    everyone: v.optional(v.boolean()),
    replyToMessageId: v.optional(v.string()),
    fileIds: v.optional(v.array(v.pipe(v.string(), v.uuid()))),
    timezone: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  }),
  async ({ workspaceId, ...request }) =>
    attempt(() => service().sendWorkspaceMessage(workspaceId, request)),
)

export const stopWorkspace = command(
  v.object({ workspaceId: WorkspaceId, turnId: v.optional(v.string()) }),
  async ({ workspaceId, turnId }) =>
    attempt(() => service().stopWorkspace(workspaceId, turnId === undefined ? {} : { turnId })),
)

export const retryWorkspaceTurn = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    turnId: v.pipe(v.string(), v.minLength(1)),
  }),
  async ({ workspaceId, requestId, turnId }) =>
    attempt(() => service().retryWorkspaceTurn(workspaceId, { requestId, turnId })),
)

export const workspaceMemories = query(
  v.object({
    workspaceId: WorkspaceId,
    before: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  }),
  async ({ workspaceId, before }) =>
    attempt(() =>
      service().workspaceMemories(workspaceId, before === undefined ? undefined : { before }),
    ),
)

export const openWorkspaceMemorySource = command(
  v.object({
    workspaceId: WorkspaceId,
    memoryId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  }),
  async ({ workspaceId, memoryId }) =>
    attempt(() => service().openWorkspaceMemorySource(workspaceId, { memoryId })),
)

export const loadWorkspaceMemories = command(
  v.object({
    workspaceId: WorkspaceId,
    before: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100))),
  }),
  async ({ workspaceId, before, limit }) =>
    attempt(() =>
      service().workspaceMemories(workspaceId, {
        ...(before === undefined ? {} : { before }),
        ...(limit === undefined ? {} : { limit }),
      }),
    ),
)

export const mutateWorkspaceMemory = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    action: v.picklist(['correct', 'delete', 'move']),
    memoryId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
    revision: v.pipe(v.number(), v.integer(), v.minValue(1)),
    content: v.optional(MessageContent),
    kind: v.optional(v.picklist(['fact', 'instruction', 'event', 'task'])),
    importance: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
    scope: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  }),
  async ({ workspaceId, ...request }) =>
    attempt(() => service().mutateWorkspaceMemory(workspaceId, request)),
)

export const markWorkspaceRead = command(
  v.object({
    workspaceId: WorkspaceId,
    lastReadSeq: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
  }),
  async ({ workspaceId, lastReadSeq }) =>
    attempt(() => service().markWorkspaceRead(workspaceId, { lastReadSeq })),
)

export const workspaceHistory = query(
  v.object({
    workspaceId: WorkspaceId,
    before: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
    limit: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(100))),
  }),
  async ({ workspaceId, before, limit }) =>
    service().workspaceTimeline(workspaceId, {
      ...(before === undefined ? {} : { before }),
      limit: limit ?? 50,
    }),
)

export const setWorkspaceMemberParticipation = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    agentId: AgentId,
    participation: WorkspaceParticipation,
  }),
  async ({ workspaceId, ...request }) =>
    attempt(() => service().setWorkspaceMemberParticipation(workspaceId, request)),
)

export const handoffsForRequests = query(
  v.object({
    agentId: AgentId,
    requestIds: v.pipe(v.array(RequestId), v.minLength(1), v.maxLength(20)),
    revision: v.number(),
  }),
  async ({ agentId, requestIds }) =>
    attempt(async () => {
      return service().workspaceHandoffReceiptsForRequests(agentId, [...new Set(requestIds)])
    }),
)

export const handoffDestination = query(WorkspaceId, async (workspaceId) =>
  attempt(() => service().handoffDestination(workspaceId)),
)

const HandoffKey = v.pipe(v.string(), v.minLength(1), v.maxLength(500))
const HandoffRevision = v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1)))

export const updateHandoff = command(
  v.object({
    handoffKey: HandoffKey,
    expectedRevision: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
    newWorkspace: v.object({
      name: WorkspaceName,
      instructions: v.optional(WorkspaceInstructions),
      memberIds: v.optional(WorkspaceMemberIds),
    }),
  }),
  async ({ handoffKey, ...request }) => attempt(() => service().updateHandoff(handoffKey, request)),
)

export const confirmHandoff = command(
  v.object({
    handoffKey: HandoffKey,
    expectedRevision: HandoffRevision,
    selectedWorkspaceId: v.optional(WorkspaceId),
  }),
  async ({ handoffKey, ...request }) =>
    attempt(() => service().confirmHandoff(handoffKey, request)),
)

export const dismissHandoff = command(
  v.object({ handoffKey: HandoffKey, expectedRevision: HandoffRevision }),
  async ({ handoffKey, ...request }) =>
    attempt(() => service().dismissHandoff(handoffKey, request)),
)

export const retryHandoff = command(
  v.object({ handoffKey: HandoffKey, expectedRevision: HandoffRevision }),
  async ({ handoffKey, ...request }) => attempt(() => service().retryHandoff(handoffKey, request)),
)

export const workspaceFiles = query(
  v.object({ workspaceId: WorkspaceId, before: v.optional(v.pipe(v.string(), v.minLength(1))) }),
  async ({ workspaceId, before }) =>
    attempt(() =>
      service().listWorkspaceFiles(workspaceId, before === undefined ? {} : { before }),
    ),
)

export const workspaceWorkFiles = query(
  v.object({
    workspaceId: WorkspaceId,
    workId: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
  }),
  async ({ workspaceId, workId }) =>
    attempt(() => service().listWorkspaceWorkFiles(workspaceId, workId)),
)

export const uploadWorkspaceFile = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    filename: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(255)),
    mediaType: v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
    bytes: v.pipe(
      v.instance(Uint8Array),
      v.check((bytes) => bytes.byteLength <= 10 * 1024 * 1024),
    ),
  }),
  async ({ workspaceId, ...request }) =>
    attempt(() => service().uploadWorkspaceFile(workspaceId, request)),
)

export const workspaceFile = query(
  v.object({ workspaceId: WorkspaceId, fileId: v.pipe(v.string(), v.minLength(1)) }),
  async ({ workspaceId, fileId }) => attempt(() => service().workspaceFile(workspaceId, fileId)),
)

export const downloadWorkspaceFile = command(
  v.object({ workspaceId: WorkspaceId, fileId: v.pipe(v.string(), v.minLength(1)) }),
  async ({ workspaceId, fileId }) => {
    try {
      const { file, bytes } = await service().downloadWorkspaceFile(workspaceId, fileId)
      return { bytes, mediaType: file.mediaType }
    } catch (failure) {
      if (failure instanceof Error && failure.message.includes('workspace_file_unavailable'))
        return null
      throw failure
    }
  },
)

export const previewWorkspaceFile = command(
  v.object({ workspaceId: WorkspaceId, fileId: v.pipe(v.string(), v.minLength(1)) }),
  ({ workspaceId, fileId }) => attempt(() => service().previewWorkspaceFile(workspaceId, fileId)),
)

export const deleteWorkspaceFile = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    fileId: v.pipe(v.string(), v.minLength(1)),
  }),
  async ({ workspaceId, ...request }) =>
    attempt(() => service().deleteWorkspaceFile(workspaceId, request)),
)

export const importWorkspaceDmArtifact = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    agentId: AgentId,
    artifactId: v.pipe(v.string(), v.minLength(1)),
  }),
  async ({ workspaceId, ...request }) =>
    attempt(() => service().importWorkspaceDmArtifact(workspaceId, request)),
)

export const agentArtifacts = query(
  v.object({ agentId: AgentId, cursor: v.optional(v.string()) }),
  async ({ agentId, cursor }) =>
    attempt(() => service().listArtifacts(agentId, cursor === undefined ? {} : { cursor })),
)

export const workspaceWorks = query(
  v.object({ workspaceId: WorkspaceId }),
  async ({ workspaceId }) => attempt(() => service().listWorks(workspaceId)),
)

export const workProgress = query(
  v.object({
    workspaceId: WorkspaceId,
    workId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  }),
  async ({ workspaceId, workId }) => attempt(() => service().workProgress(workspaceId, workId)),
)

export const workSchedules = query(
  v.object({ workspaceId: WorkspaceId }),
  async ({ workspaceId }) => attempt(() => service().listWorkSchedules(workspaceId)),
)

export const createWorkSchedule = command(
  v.object({
    requestId: RequestId,
    workspaceId: WorkspaceId,
    sourceMessageId: v.pipe(v.string(), v.minLength(1)),
    assigneeAgentId: AgentId,
    title: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
    context: v.optional(v.pipe(v.string(), v.maxLength(4000))),
    allowedTools: v.optional(v.array(v.string())),
    inputIds: v.optional(v.array(v.pipe(v.string(), v.minLength(1)))),
    everySeconds: v.pipe(v.number(), v.integer(), v.minValue(60)),
    startAt: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
    maxExecutions: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100))),
  }),
  async (input) => attempt(() => service().createWorkSchedule(input)),
)

export const controlWorkSchedule = command(
  v.object({
    workspaceId: WorkspaceId,
    scheduleId: v.pipe(v.string(), v.minLength(1)),
    requestId: RequestId,
    action: v.picklist(['pause', 'resume', 'cancel']),
  }),
  async ({ workspaceId, scheduleId, requestId, action }) =>
    attempt(() => service().controlWorkSchedule(workspaceId, scheduleId, { requestId, action })),
)

export const startWork = command(
  v.object({
    requestId: RequestId,
    workspaceId: WorkspaceId,
    sourceMessageId: v.pipe(v.string(), v.minLength(1)),
    assigneeAgentId: AgentId,
    title: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
    context: v.optional(v.pipe(v.string(), v.maxLength(4000))),
    allowedTools: v.optional(v.array(v.string())),
    inputIds: v.optional(v.array(v.pipe(v.string(), v.minLength(1)))),
  }),
  async (input) => attempt(() => service().startWork(input)),
)

const WorkKey = v.object({
  workspaceId: WorkspaceId,
  workId: v.pipe(v.string(), v.minLength(1)),
  requestId: RequestId,
})

export const followUpWork = command(
  v.object({
    workspaceId: WorkspaceId,
    workId: v.pipe(v.string(), v.minLength(1)),
    requestId: RequestId,
    content: v.pipe(v.string(), v.minLength(1), v.maxLength(16_000)),
    mode: v.picklist(['followUp', 'steer']),
  }),
  async ({ workspaceId, workId, ...request }) =>
    attempt(() => service().followUpWork(workspaceId, workId, request)),
)

export const pauseWork = command(WorkKey, async ({ workspaceId, workId, requestId }) =>
  attempt(() => service().pauseWork(workspaceId, workId, { requestId })),
)
export const resumeWork = command(WorkKey, async ({ workspaceId, workId, requestId }) =>
  attempt(() => service().resumeWork(workspaceId, workId, { requestId })),
)
export const stopWork = command(WorkKey, async ({ workspaceId, workId, requestId }) =>
  attempt(() => service().stopWork(workspaceId, workId, { requestId })),
)
export const retryWork = command(WorkKey, async ({ workspaceId, workId, requestId }) =>
  attempt(() => service().retryWork(workspaceId, workId, { requestId })),
)
export const resolveWorkApproval = command(
  v.object({
    workspaceId: WorkspaceId,
    workId: v.pipe(v.string(), v.minLength(1)),
    requestId: RequestId,
    approvalId: v.pipe(v.string(), v.minLength(1)),
    decision: v.picklist(['approve', 'deny']),
    scope: v.optional(v.literal('work')),
    note: v.optional(v.string()),
  }),
  async ({ workspaceId, workId, ...request }) =>
    attempt(() => service().resolveWorkApproval(workspaceId, workId, request)),
)
export const answerWork = command(
  v.object({
    workspaceId: WorkspaceId,
    workId: v.pipe(v.string(), v.minLength(1)),
    requestId: RequestId,
    approvalId: v.pipe(v.string(), v.minLength(1)),
    selected: v.optional(v.array(v.number())),
  }),
  async ({ workspaceId, workId, ...request }) =>
    attempt(() => service().answerWork(workspaceId, workId, request)),
)
