import { isConstraintError } from '../../lib/errors.ts'
import { parseJsonValue } from '../../lib/reylo.ts'
import { stableArgsJson } from '../../lib/stable-args-json.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import {
  WORKSPACE_DIRECTORY_OBJECT_NAME,
  workspaceObjectName,
} from '../../lib/workspace-object-name.ts'
import type { WorkspaceState } from '../../agent/workspace/types.ts'
import {
  workspaceMessageViewOf as messageViewOf,
  workspaceMemberViews,
  workspaceTurnViewOf as turnViewOf,
  workspaceViewOf as viewOf,
} from '../../agent/workspace/views.ts'
import type {
  ChangeWorkspaceMembersRequest,
  CreateWorkspaceRequest,
  UpdateWorkspaceRequest,
  WorkspaceHistoryPage,
  WorkspaceHistoryQuery,
  WorkspaceLifecycleRequest,
  WorkspaceListFilter,
  WorkspaceMarkReadRequest,
  WorkspaceReadPosition,
  WorkspaceRetryRequest,
  WorkspaceRetryResponse,
  WorkspaceSendRequest,
  SetWorkspaceMemberParticipationRequest,
  WorkspaceSendResponse,
  WorkspaceStopRequest,
  WorkspaceSubscribeOptions,
  WorkspaceStopResponse,
  WorkspaceSummary,
  WorkspaceView,
} from '../../protocol.ts'
import { CreateWorkspaceSchema, parseInput } from '../../validation.ts'
import type { AgentRow, ManagementDb } from '../db.ts'
import { listRegistryAgents } from '../registry.repository.ts'
import { admitAgent } from '../registry.service.ts'
import {
  findWorkspaceByCreateRequestId,
  findWorkspaceById,
  insertWorkspaceDirectory,
  listWorkspaceDirectory,
} from '../workspace.repository.ts'
import type { WorkspaceDirectoryRow } from '../workspace.repository.ts'
import type { ManagementCall } from './agents.service.ts'

async function validateMembers(db: ManagementDb, memberIds: readonly string[]): Promise<void> {
  for (const agentId of memberIds) await admitAgent(db, agentId, 'chat')
}

async function agentDirectory(db: ManagementDb): Promise<ReadonlyMap<string, AgentRow>> {
  const rows = await listRegistryAgents(db, {})
  return new Map(rows.map((row) => [row.agentId, row]))
}

function summaryOf(
  row: WorkspaceDirectoryRow,
  agents: ReadonlyMap<string, AgentRow>,
): WorkspaceSummary {
  if (row.status === 'creating') throw new Error(`workspace_not_initialized: ${row.workspaceId}`)
  return {
    workspaceId: row.workspaceId,
    name: row.name,
    status: row.status,
    members: workspaceMemberViews(row.memberIds, agents, row.participations),
    revision: row.projectionRevision,
    lastMessageSeq: row.lastMessageSeq,
    unreadCount: Math.max(0, row.lastMessageSeq - row.readPosition),
    working: row.activeTurnCount > 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function stubOf(call: ManagementCall, row: WorkspaceDirectoryRow) {
  return call.env.AGENTS.getByName(row.objectName)
}

async function workspaceViewOf(
  call: ManagementCall,
  state: WorkspaceState,
): Promise<WorkspaceView> {
  const agents = await agentDirectory(call.db)
  return viewOf(state, agents)
}

async function ensureInitialized(
  call: ManagementCall,
  row: WorkspaceDirectoryRow,
): Promise<WorkspaceState> {
  const payload = parseInput(CreateWorkspaceSchema, parseJsonValue(row.createPayloadJson))
  return stubOf(call, row).initializeWorkspace({
    workspaceId: row.workspaceId,
    name: payload.name,
    instructions: payload.instructions ?? '',
    memberIds: payload.memberIds,
    requestId: payload.requestId,
    createPayloadJson: row.createPayloadJson,
    createdAt: row.createdAt,
  })
}

async function rowOrThrow(
  call: ManagementCall,
  workspaceId: string,
): Promise<WorkspaceDirectoryRow> {
  const row = await findWorkspaceById(call.db, workspaceId)
  if (row === undefined) throw new TypeError(`Unknown workspace: ${workspaceId}`)
  return row
}

async function initializedRow(
  call: ManagementCall,
  workspaceId: string,
): Promise<WorkspaceDirectoryRow> {
  const row = await rowOrThrow(call, workspaceId)
  if (row.status === 'creating') {
    await ensureInitialized(call, row)
    return (await findWorkspaceById(call.db, workspaceId)) ?? row
  }
  return row
}

export async function listWorkspaces(
  call: ManagementCall,
  filter: WorkspaceListFilter,
): Promise<WorkspaceSummary[]> {
  const rows = await listWorkspaceDirectory(call.db, filter)
  if (rows.length === 0) return []
  let currentRows = rows
  if (rows.some((row) => row.status === 'creating')) {
    for (const row of rows) if (row.status === 'creating') await ensureInitialized(call, row)
    currentRows = (await listWorkspaceDirectory(call.db, filter)).filter(
      (row) => row.status !== 'creating',
    )
  }
  const agents = await agentDirectory(call.db)
  return currentRows.map((row) => summaryOf(row, agents))
}

export async function getWorkspace(
  call: ManagementCall,
  workspaceId: string,
): Promise<WorkspaceView> {
  const row = await rowOrThrow(call, workspaceId)
  const state =
    row.status === 'creating'
      ? await ensureInitialized(call, row)
      : await stubOf(call, row).workspaceState()
  return workspaceViewOf(call, state)
}

export async function createWorkspace(
  call: ManagementCall,
  request: CreateWorkspaceRequest,
): Promise<WorkspaceView> {
  const createPayloadJson = stableArgsJson(request)
  const replay = async (row: WorkspaceDirectoryRow): Promise<WorkspaceView> => {
    if (row.createPayloadJson !== createPayloadJson) {
      throw new TypeError('Request ID already used for a different workspace creation')
    }
    const state = await ensureInitialized(call, row)
    return workspaceViewOf(call, state)
  }
  const existing = await findWorkspaceByCreateRequestId(call.db, request.requestId)
  if (existing !== undefined) return replay(existing)
  await validateMembers(call.db, request.memberIds)
  const workspaceId = uuidv7(call.now)
  const row: WorkspaceDirectoryRow = {
    workspaceId,
    objectName: workspaceObjectName(workspaceId),
    name: request.name,
    instructions: request.instructions ?? '',
    status: 'creating',
    memberIds: [],
    participations: {},
    projectionRevision: 0,
    lastMessageSeq: 0,
    readPosition: 0,
    activeTurnCount: 0,
    createRequestId: request.requestId,
    createPayloadJson,
    createdAt: call.now,
    updatedAt: call.now,
  }
  try {
    await insertWorkspaceDirectory(call.db, {
      workspaceId: row.workspaceId,
      objectName: row.objectName,
      name: row.name,
      createRequestId: row.createRequestId,
      createPayloadJson,
      createdAt: call.now,
    })
  } catch (error) {
    if (!isConstraintError(error)) throw error
    const raced = await findWorkspaceByCreateRequestId(call.db, request.requestId)
    if (raced === undefined) throw error
    return replay(raced)
  }
  const state = await ensureInitialized(call, row)
  return workspaceViewOf(call, state)
}

export async function updateWorkspace(
  call: ManagementCall,
  workspaceId: string,
  request: UpdateWorkspaceRequest,
): Promise<WorkspaceView> {
  const row = await initializedRow(call, workspaceId)
  const state = await stubOf(call, row).updateWorkspace(request)
  return workspaceViewOf(call, state)
}

export async function changeWorkspaceMembers(
  call: ManagementCall,
  workspaceId: string,
  request: ChangeWorkspaceMembersRequest,
): Promise<WorkspaceView> {
  const row = await initializedRow(call, workspaceId)
  const stub = stubOf(call, row)
  const replayed = await stub.workspaceMembersReplay(request)
  if (replayed !== null) return workspaceViewOf(call, replayed)
  const current = new Set((await stub.workspaceState()).memberIds)
  await validateMembers(
    call.db,
    request.memberIds.filter((agentId) => !current.has(agentId)),
  )
  const state = await stub.changeWorkspaceMembers(request)
  return workspaceViewOf(call, state)
}

export async function setWorkspaceMemberParticipation(
  call: ManagementCall,
  workspaceId: string,
  request: SetWorkspaceMemberParticipationRequest,
): Promise<WorkspaceView> {
  const row = await initializedRow(call, workspaceId)
  const state = await stubOf(call, row).setWorkspaceMemberParticipation(request)
  return workspaceViewOf(call, state)
}

export async function archiveWorkspace(
  call: ManagementCall,
  workspaceId: string,
  request: WorkspaceLifecycleRequest,
): Promise<WorkspaceView> {
  const row = await initializedRow(call, workspaceId)
  const state = await stubOf(call, row).archiveWorkspace(request)
  return workspaceViewOf(call, state)
}

export async function restoreWorkspace(
  call: ManagementCall,
  workspaceId: string,
  request: WorkspaceLifecycleRequest,
): Promise<WorkspaceView> {
  const row = await initializedRow(call, workspaceId)
  const state = await stubOf(call, row).restoreWorkspace(request)
  return workspaceViewOf(call, state)
}

export async function workspaceTimeline(
  call: ManagementCall,
  workspaceId: string,
  query: WorkspaceHistoryQuery,
): Promise<WorkspaceHistoryPage> {
  const row = await initializedRow(call, workspaceId)
  const state = await stubOf(call, row).workspaceHistory({
    ...(query.before === undefined ? {} : { before: query.before }),
    limit: query.limit ?? 50,
  })
  return {
    messages: state.messages.map(messageViewOf),
    turns: state.turns.map(turnViewOf),
    routingMessageIds: state.routingMessageIds,
    ...(state.nextBefore === undefined ? {} : { nextBefore: state.nextBefore }),
    readPosition: state.readPosition,
  }
}

export async function sendWorkspaceMessage(
  call: ManagementCall,
  workspaceId: string,
  request: WorkspaceSendRequest,
): Promise<WorkspaceSendResponse> {
  const row = await initializedRow(call, workspaceId)
  const result = await stubOf(call, row).workspaceSend({
    requestId: request.requestId,
    content: request.content,
    ...(request.context === undefined ? {} : { context: request.context }),
    ...(request.mentions === undefined ? {} : { mentions: request.mentions }),
    ...(request.everyone === true ? { everyone: true } : {}),
    ...(request.replyToMessageId === undefined
      ? {}
      : { replyToMessageId: request.replyToMessageId }),
  })
  return {
    message: messageViewOf(result.message),
    turns: result.turns.map(turnViewOf),
    needsMemberSelection: result.needsMemberSelection,
    routing: result.routing,
    ...(result.cancelledTurns === undefined
      ? {}
      : { cancelledTurns: result.cancelledTurns.map(turnViewOf) }),
  }
}

export async function stopWorkspace(
  call: ManagementCall,
  workspaceId: string,
  request: WorkspaceStopRequest,
): Promise<WorkspaceStopResponse> {
  const row = await initializedRow(call, workspaceId)
  const result = await stubOf(call, row).workspaceStop(
    request.turnId === undefined ? {} : { turnId: request.turnId },
  )
  return {
    stoppedTurnIds: result.stoppedTurnIds,
    turns: result.turns.map(turnViewOf),
    ...(result.cancelledRouteMessageIds === undefined
      ? {}
      : { cancelledRouteMessageIds: result.cancelledRouteMessageIds }),
  }
}

export async function retryWorkspaceTurn(
  call: ManagementCall,
  workspaceId: string,
  request: WorkspaceRetryRequest,
): Promise<WorkspaceRetryResponse> {
  const row = await initializedRow(call, workspaceId)
  const turn = await stubOf(call, row).workspaceRetry({
    requestId: request.requestId,
    turnId: request.turnId,
  })
  return { turn: turnViewOf(turn) }
}

export async function subscribeWorkspace(
  call: ManagementCall,
  workspaceId: string,
  options: WorkspaceSubscribeOptions,
): Promise<ReadableStream<Uint8Array>> {
  const row = await initializedRow(call, workspaceId)
  return stubOf(call, row).workspaceSubscribe({ detail: options.detail === true })
}

export async function markWorkspaceRead(
  call: ManagementCall,
  workspaceId: string,
  request: WorkspaceMarkReadRequest,
): Promise<WorkspaceReadPosition> {
  const row = await initializedRow(call, workspaceId)
  const lastReadSeq = await stubOf(call, row).workspaceMarkRead({
    lastReadSeq: request.lastReadSeq,
  })
  return { lastReadSeq }
}

export async function subscribeWorkspaceDirectory(
  call: ManagementCall,
): Promise<ReadableStream<Uint8Array>> {
  return call.env.AGENTS.getByName(WORKSPACE_DIRECTORY_OBJECT_NAME).subscribeWorkspaceDirectory()
}
