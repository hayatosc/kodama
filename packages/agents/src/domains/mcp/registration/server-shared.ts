import { pushDesired } from '../../registry/agents.ts'
import type { ManagementCall } from '../../registry/call.ts'
import type { ApplyResult } from '../../../protocol.ts'
import {
  listMcpCatalogRecipientPage,
  listMcpNoticeRecipients,
  listMcpRevocationRecipients,
  moveMcpCatalogNoticeCursor,
  moveMcpRevocationCursor,
} from './catalog-db.ts'

export function creationAssignmentId(agentId: string, version: number) {
  return `mcp.create-attachment:${agentId}:${version}`
}

export interface McpSyncPolicyFence {
  creationVersion?: number
  revision: number
  syncVersion: number
  expectedCatalogVersion?: number | null
  requireEnabled?: boolean
  requireSyncEnabled?: boolean
  preserveDenies?: boolean
}

export async function pushDesiredSafe(
  call: ManagementCall,
  agentId: string,
  fallbackAppliedVersion: number,
): Promise<ApplyResult> {
  try {
    return await pushDesired(call, agentId)
  } catch {
    return { state: 'failed', appliedVersion: fallbackAppliedVersion }
  }
}

export async function notifyMcpAssignments(call: ManagementCall, serverId?: string) {
  const pageSize = 100
  if (serverId === undefined) {
    const recipients = await listMcpRevocationRecipients(call.db, pageSize)
    for (const recipient of recipients) {
      try {
        await call.env.AGENTS.getByName(recipient.agentId).mcpCredentialNotice(
          recipient.credentialId,
        )
      } catch {}
    }
    const last = recipients.length === pageSize ? recipients.at(-1) : undefined
    await moveMcpRevocationCursor(call.db, last?.agentId ?? '', last?.credentialId ?? '')
  }
  const recipients =
    serverId === undefined
      ? await listMcpCatalogRecipientPage(call.db, pageSize)
      : await listMcpNoticeRecipients(call.db, serverId)
  for (const recipient of recipients) {
    try {
      await call.env.AGENTS.getByName(recipient.agentId).mcpCatalogNotice(recipient.serverId)
    } catch {}
  }
  if (serverId === undefined) {
    const last = recipients.length === pageSize ? recipients.at(-1) : undefined
    await moveMcpCatalogNoticeCursor(call.db, last?.serverId ?? '', last?.agentId ?? '')
  }
}
