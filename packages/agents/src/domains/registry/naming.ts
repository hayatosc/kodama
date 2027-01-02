import { errorText, isConstraintError } from '../../shared/errors.ts'
import { runBatch } from '../../shared/reylo.ts'
import { uuidv7 } from '../../shared/uuid.ts'
import type { AgentSummary, AvatarChoice, RenameAgentRequest } from '../../protocol.ts'
import type { ManagementCall } from './call.ts'
import { auditStatement } from './audit.ts'
import { agentWriteFence, renameAgentStatement, updateAvatarStatement } from './registry-db.ts'
import { agentRow, summaryOf } from './registry.ts'
import { assertNotRemoved } from './row-state.ts'

export function renameStatements(
  call: ManagementCall,
  agentId: string,
  change: RenameAgentRequest,
) {
  return [
    renameAgentStatement(call.db, {
      displayName: change.displayName ?? null,
      updateSlug: change.slug === undefined ? 0 : 1,
      slug: change.slug ?? null,
      updatedAt: call.now,
      agentId,
    }),
    auditStatement(call.db, {
      opId: `agent.rename:${agentId}:${uuidv7(call.now)}`,
      at: call.now,
      source: call.source,
      action: 'agent.rename',
      targetKind: 'agent',
      targetId: agentId,
      detail: { ...change },
    }),
  ]
}

export async function renameAgent(
  call: ManagementCall,
  agentId: string,
  change: RenameAgentRequest,
  expectedDisplayName?: string,
): Promise<AgentSummary> {
  assertNotRemoved(await agentRow(call.db, agentId))
  const [fence, release] = agentWriteFence(call.db, agentId, expectedDisplayName)
  try {
    await runBatch(call.db, [fence, ...renameStatements(call, agentId, change), release])
  } catch (error) {
    if (isConstraintError(error) && /agents\.slug/.test(errorText(error))) {
      throw new TypeError(`slug is taken: ${change.slug}`)
    }
    if (isConstraintError(error)) {
      const current = await agentRow(call.db, agentId)
      assertNotRemoved(current)
      if (expectedDisplayName !== undefined && current.displayName !== expectedDisplayName)
        return summaryOf(await agentRow(call.db, agentId))
    }
    throw error
  }
  return summaryOf(await agentRow(call.db, agentId))
}

export async function setAgentAvatar(
  call: ManagementCall,
  agentId: string,
  avatar: AvatarChoice | null,
): Promise<AgentSummary> {
  assertNotRemoved(await agentRow(call.db, agentId))
  const [fence, release] = agentWriteFence(call.db, agentId)
  try {
    await runBatch(call.db, [
      fence,
      updateAvatarStatement(call.db, {
        agentId,
        avatarJson: avatar && JSON.stringify(avatar),
        updatedAt: call.now,
      }),
      auditStatement(call.db, {
        opId: `agent.avatar:${agentId}:${uuidv7(call.now)}`,
        at: call.now,
        source: call.source,
        action: 'agent.avatar',
        targetKind: 'agent',
        targetId: agentId,
        detail: { ...avatar },
      }),
      release,
    ])
  } catch (error) {
    if (isConstraintError(error)) assertNotRemoved(await agentRow(call.db, agentId))
    throw error
  }
  return summaryOf(await agentRow(call.db, agentId))
}
