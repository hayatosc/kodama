/** Credential assignments update grants, configuration versions, indexes, and audit atomically. @module */
import { auditStatement } from '../control-plane/audit.service.ts'
import { parseSettings } from '../control-plane/config.ts'
import { agentWriteFence, findAgentById } from '../control-plane/registry.repository.ts'
import { listAgentRows } from '../control-plane/registry.service.ts'
import { versionRow, writeVersionStatements } from '../control-plane/versions.service.ts'
import { pushDesired } from '../control-plane/workflows/agents.service.ts'
import type { ManagementCall } from '../control-plane/workflows/agents.service.ts'
import { isConstraintError } from '../lib/errors.ts'
import { runBatch } from '../lib/reylo.ts'
import { uuidv7 } from '../lib/uuid.ts'
import { parseAgentId } from '../validation.ts'
import {
  deleteCredentialGrantStatement,
  findCredentialGrant,
  insertCredentialGrantIgnoreStatement,
  referenceStatements,
  versionWriteFence,
} from './grants.repository.ts'
import { credentialRow } from './management.service.ts'

/**
 * Assign or unassign one credential, for one agent or every current agent, as one D1 transaction.
 * Unassigning it from an agent that does not select it removes only its grant, with no version.
 */
export async function assignCredential(
  call: ManagementCall,
  credentialId: string,
  target: string,
  remove = false,
) {
  const credential = await credentialRow(call, credentialId)
  if (!remove && credential.status !== 'active')
    throw new Error('credential_unavailable: inactive credential')
  // Deleted agents take no new versions; their grants and references go with the purge.
  const removed = (row: { status: string }) => row.status === 'deleting' || row.status === 'deleted'
  const targets =
    target === 'all'
      ? (await listAgentRows(call.db, {})).filter((row) => !removed(row))
      : await (async () => {
          const row = await findAgentById(call.db, parseAgentId(target))
          if (!row) throw new TypeError('Unknown agent')
          if (removed(row))
            throw new Error(`credential_unavailable: agent ${row.agentId} is ${row.status}`)
          return [row]
        })()
  const changes = await Promise.all(
    targets.map(async (agent) => {
      const row = await versionRow(call.db, agent.agentId, agent.currentVersion)
      if (!row) throw new Error('Agent has no configuration')
      const settings = parseSettings(call.models, JSON.parse(row.settingsJson))
      // An agent that does not select it only loses its grant; a version would change nothing.
      if (remove && settings.credentials?.primary[credential.provider] !== credentialId)
        return { agent, updated: settings, statements: [], versioned: false }
      const next = { primary: { ...settings.credentials?.primary } }
      if (remove) {
        if (next.primary[credential.provider] === credentialId)
          delete next.primary[credential.provider]
      } else next.primary[credential.provider] = credentialId
      const updated = { ...settings, credentials: next }
      const statements = writeVersionStatements(
        call.db,
        {
          source: call.source,
          now: call.now,
          opId: uuidv7(),
        },
        agent.agentId,
        agent.currentVersion,
        updated,
        { comment: remove ? 'Credential unassigned' : 'Credential assigned' },
      )
      return { agent, updated, statements, versioned: true }
    }),
  )
  const batch = [
    auditStatement(call.db, {
      opId: uuidv7(),
      at: call.now,
      source: call.source,
      action: remove ? 'credential.unassign' : 'credential.assign',
      targetKind: 'system',
      targetId: credentialId,
      detail: {
        kind: credential.kind,
        provider: credential.provider,
        fingerprint: credential.fingerprint,
        agents: targets.map((row) => row.agentId),
      },
    }),
    ...changes.flatMap(({ agent, updated, statements, versioned }) => {
      const [fence, release] = agentWriteFence(call.db, agent.agentId)
      const references = versioned ? referenceStatements(call.db, agent.agentId, updated) : []
      // Unselected was read from this version; a version that selects the credential since keeps
      // its grant.
      const pinned = versioned
        ? undefined
        : versionWriteFence(call.db, agent.agentId, agent.currentVersion)
      return [
        fence,
        ...(pinned ? [pinned[0]] : []),
        ...statements,
        ...(remove
          ? [...references, deleteCredentialGrantStatement(call.db, credentialId, agent.agentId)]
          : [
              insertCredentialGrantIgnoreStatement(call.db, credentialId, agent.agentId),
              ...references,
            ]),
        ...(pinned ? [pinned[1]] : []),
        release,
      ]
    }),
  ]
  try {
    await runBatch(call.db, batch)
  } catch (error) {
    if (!isConstraintError(error)) throw error
    // An agent that started deleting after it was read stops the whole assignment.
    for (const { agent } of changes) {
      const now = await findAgentById(call.db, agent.agentId)
      if (now && removed(now))
        throw new Error(`credential_unavailable: agent ${agent.agentId} is ${now.status}`)
    }
    // So did a new version of an agent this read as not selecting the credential.
    for (const { agent, versioned } of changes) {
      const now = await findAgentById(call.db, agent.agentId)
      if (!versioned && now && now.currentVersion !== agent.currentVersion)
        throw new Error(
          `credential_conflict: agent ${agent.agentId} changed its settings while unassigning; try again`,
        )
    }
    // So did a grant of another credential an agent keeps that was removed after it was read.
    for (const { agent, updated } of changes)
      for (const kept of Object.values(updated.credentials?.primary ?? {}))
        if (kept !== credentialId && !(await findCredentialGrant(call.db, kept, agent.agentId)))
          throw new Error(
            `credential_unavailable: credential ${kept} is no longer granted to agent ${agent.agentId}`,
          )
    throw error
  }
  await Promise.all(
    changes.map(async ({ agent, versioned }) => {
      try {
        await call.env.AGENTS.getByName(agent.objectName).invalidateCredentials()
      } catch {
        console.error(`Invalidating credentials of agent ${agent.agentId} failed`)
      }
      if (!versioned) return
      try {
        await pushDesired(call, agent.agentId)
      } catch {
        // Reconciliation retries committed versions; never log credential-bearing errors.
        console.error(`Pushing desired version to agent ${agent.agentId} failed`)
      }
    }),
  )
  return {
    credentialId,
    agents: changes.map(({ agent, versioned }) => ({
      agentId: agent.agentId,
      version: versioned ? agent.currentVersion + 1 : agent.currentVersion,
    })),
  }
}
