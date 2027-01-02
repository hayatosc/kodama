import { WORKSPACE_MEMBER_LIMIT } from '../../protocol/workspaces.ts'
import type {
  HandoffAction,
  HandoffNewWorkspace,
  HandoffRewrite,
  HandoffView,
} from '../../protocol.ts'
import { isTrivialAcknowledgement } from './acknowledgement.ts'
import type { ManagementDb } from '../registry/db.ts'
import type { ManagementCall } from '../registry/call.ts'
import { listRegistryAgentsByIds } from '../registry/registry-db.ts'
import type { HandoffRecord } from '../registry/handoff.ts'
import { getWorkspace } from './workspaces.ts'

export interface HandoffAuthority {
  rewrite?: HandoffRewrite
  sourceAgentId: string
  sourceRequestId: string
  sourceSubmissionIds: string[]
  mainAgentId: string
  mainGeneration: number
}

export function viewOf(record: HandoffRecord): HandoffView {
  return {
    handoffKey: record.handoffKey,
    state: record.state,
    action: record.action,
    sourceAgentId: record.sourceAgentId,
    sourceRequestId: record.sourceRequestId,
    sourceSubmissionIds: record.sourceSubmissionIds,
    sourceLink: `/?agent=${record.sourceAgentId}&request=${record.sourceRequestId}`,
    mainAgentId: record.mainAgentId,
    mainGeneration: record.mainGeneration,
    candidateWorkspaceIds: record.candidateWorkspaceIds,
    ...(record.selectedWorkspaceId === undefined
      ? {}
      : { selectedWorkspaceId: record.selectedWorkspaceId }),
    ...(record.newWorkspace === undefined ? {} : { newWorkspace: record.newWorkspace }),
    requestText: record.requestText,
    ...(record.summary === undefined ? {} : { summary: record.summary }),
    ...(record.resultWorkspaceId === undefined
      ? {}
      : { resultWorkspaceId: record.resultWorkspaceId }),
    ...(record.resultMessageId === undefined ? {} : { resultMessageId: record.resultMessageId }),
    ...(record.destinationLink === undefined ? {} : { destinationLink: record.destinationLink }),
    ...(record.state === 'sent' && record.error === 'workspace_member_selection_required'
      ? { needsMemberSelection: true }
      : record.error === undefined
        ? {}
        : { error: record.error }),
    revision: record.revision,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

export function handoffKey(authority: HandoffAuthority): string {
  return `handoff-${authority.mainAgentId}-${authority.mainGeneration}-${authority.sourceRequestId}`
}

function sameDestination(a: HandoffRecord, b: HandoffRecord): boolean {
  return (
    a.action === b.action &&
    a.requestText === b.requestText &&
    (a.summary ?? '') === (b.summary ?? '') &&
    JSON.stringify(a.candidateWorkspaceIds) === JSON.stringify(b.candidateWorkspaceIds) &&
    a.selectedWorkspaceId === b.selectedWorkspaceId &&
    JSON.stringify(a.newWorkspace ?? null) === JSON.stringify(b.newWorkspace ?? null)
  )
}

export function sameProposal(a: HandoffRecord, b: HandoffRecord): boolean {
  return sameDestination(a, b) && a.mainGeneration === b.mainGeneration
}

async function eligibleMemberIds(
  db: ManagementDb,
  memberIds: readonly string[],
): Promise<string[]> {
  const unique = [...new Set(memberIds)]
  if (unique.length > WORKSPACE_MEMBER_LIMIT) throw new TypeError('handoff_too_many_members')
  const rows = await listRegistryAgentsByIds(db, unique)
  const eligible = new Set(
    rows
      .filter((row) => row.kind === 'working' && row.status === 'active')
      .map((row) => row.agentId),
  )
  for (const id of unique) {
    if (!eligible.has(id)) throw new TypeError(`handoff_ineligible_recipient: ${id}`)
  }
  return unique
}

export async function validatedCandidates(
  call: ManagementCall,
  workspaceIds: readonly string[],
): Promise<string[]> {
  const unique = [...new Set(workspaceIds)]
  for (const id of unique) {
    const view = await getWorkspace(call, id).catch(() => undefined)
    if (view === undefined || view.status !== 'active') {
      throw new TypeError(`handoff_destination_unavailable: ${id}`)
    }
  }
  return unique
}

/** The text after a directive that names the destination; undefined when it names another one. */
export function directiveBody(
  content: string,
  action: HandoffAction,
  name: string,
): string | undefined {
  const text = content.trim()
  if (action === 'open') {
    return [
      `${name}を開いて`,
      `${name}を開く`,
      `${name}を表示して`,
      `${name}を移動して`,
      `open ${name}`,
    ].includes(text)
      ? ''
      : undefined
  }
  const prefix = [
    `${name}に送って：`,
    `${name}に送って:`,
    `${name}へ送って：`,
    `${name}へ送って:`,
    `send to ${name}:`,
  ].find((item) => text.startsWith(item))
  return prefix === undefined ? undefined : text.slice(prefix.length).trim()
}

export function explicitDirective(
  content: string,
  action: HandoffAction,
  destinationName: string,
  requestText: string,
): boolean {
  const body = directiveBody(content, action, destinationName)
  return body !== undefined && (action === 'open' || body === requestText.trim())
}

export async function revalidateNewWorkspace(
  db: ManagementDb,
  newWorkspace: HandoffNewWorkspace,
  mainAgentId: string,
  includeMain: boolean,
): Promise<HandoffNewWorkspace> {
  const memberIds = includeMain
    ? [...new Set([mainAgentId, ...newWorkspace.memberIds])]
    : newWorkspace.memberIds
  return { ...newWorkspace, memberIds: await eligibleMemberIds(db, memberIds) }
}

export async function validateRecord(
  call: ManagementCall,
  record: HandoffRecord,
): Promise<HandoffRecord> {
  if (record.newWorkspace !== undefined) {
    return {
      ...record,
      newWorkspace: await revalidateNewWorkspace(
        call.db,
        record.newWorkspace,
        record.mainAgentId,
        false,
      ),
    }
  }
  const destinationId =
    record.selectedWorkspaceId !== undefined
      ? record.selectedWorkspaceId
      : record.candidateWorkspaceIds.length === 1
        ? record.candidateWorkspaceIds[0]
        : undefined
  if (destinationId !== undefined) {
    if (!record.candidateWorkspaceIds.includes(destinationId)) {
      throw new TypeError('handoff_destination_required')
    }
    await validatedCandidates(call, [destinationId])
    if (record.action !== 'open') {
      // The room stores an acknowledgement without starting a reply, so it needs no recipient.
      const acknowledgement = isTrivialAcknowledgement(record.requestText)
      const view = await getWorkspace(call, destinationId).catch(() => undefined)
      if (
        view === undefined ||
        view.status !== 'active' ||
        !view.members.some(
          (member) =>
            member.status === 'active' && (acknowledgement || member.participation !== 'mentioned'),
        )
      ) {
        throw new TypeError(`handoff_destination_unavailable: ${destinationId}`)
      }
    }
  } else if (record.candidateWorkspaceIds.length !== 1) {
    throw new TypeError('handoff_destination_required')
  }
  return record
}
