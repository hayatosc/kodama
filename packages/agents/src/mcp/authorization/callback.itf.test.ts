/**
 * Replays Quint's OAuth callback traces against the transaction SQL.
 *
 * `sent` is the caller's memory of the code post. The row stores the phase,
 * and the server revision stores whether completion can still match.
 *
 * @module
 */
import { describe, expect, it } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import callbackTraces from '../../testing/itf-traces/oauth-callback.json'
import { itfBoolean, itfNumber, itfString, readReplayTraces } from '../../testing/itf.ts'
import type { ItfStep } from '../../testing/itf.ts'
import { management } from '../../testing/management.ts'
import {
  insertMcpServerStatement,
  updateMcpServerStatement,
} from '../registration/catalog.repository.ts'
import { findMcpServerById } from '../registration/catalog.repository.ts'
import {
  claimMcpOAuthTransaction,
  completeMcpOAuthTransactionStatement,
  expireMcpOAuthTransactionStatement,
  failMcpOAuthTransactionStatement,
  insertMcpOAuthTransactionStatement,
  listMcpOAuthTransactionsByServer,
} from './oauth.repository.ts'

const traces = readReplayTraces(callbackTraces)

function model(step: ItfStep) {
  return {
    phase: itfString(step, 'phase'),
    sent: itfBoolean(step, 'sent'),
    serverOk: itfBoolean(step, 'serverOk'),
    claims: itfNumber(step, 'claims'),
  }
}

describe('OAuth callback ITF replay', () => {
  it('matches the transaction row after every step', async () => {
    for (const trace of traces) {
      const serverId = uuidv7()
      const transactionId = uuidv7()
      const now = Date.now()
      await insertMcpServerStatement(management, {
        serverId,
        shortId: serverId,
        name: 'replay',
        endpoint: `https://${serverId}.example/mcp`,
        createdAt: now,
        updatedAt: now,
      }).run()
      await insertMcpOAuthTransactionStatement(management, {
        requestId: null,
        transactionId,
        serverId,
        serverRevision: 1,
        stateDigest: transactionId,
        browserDigest: `${transactionId}-browser`,
        bindingJson: '{}',
        verifierId: uuidv7(),
        expiresAt: now + 3_600_000,
        createdAt: now,
      }).run()
      const memory = { sent: false, claims: 0 }
      for (const step of trace.steps) {
        if (step.action === 'claimCode' || step.action === 'claimDeny') {
          const changes = await claimMcpOAuthTransaction(
            management,
            transactionId,
            step.action === 'claimCode' ? 'exchanging' : 'denied',
          )
          if (changes !== 1) throw new Error(`seed ${trace.seed} ${step.action} changed ${changes}`)
          memory.claims += 1
        } else if (step.action === 'send') {
          memory.sent = true
        } else if (step.action === 'complete') {
          const changes =
            (await completeMcpOAuthTransactionStatement(management, uuidv7(), transactionId).run())
              .meta.changes ?? 0
          if (changes !== 1) throw new Error(`seed ${trace.seed} complete changed ${changes}`)
        } else if (step.action === 'markFailed') {
          const changes =
            (await failMcpOAuthTransactionStatement(management, transactionId).run()).meta
              .changes ?? 0
          if (changes !== 1) throw new Error(`seed ${trace.seed} markFailed changed ${changes}`)
        } else if (step.action === 'expire') {
          const changes =
            (await expireMcpOAuthTransactionStatement(management, transactionId).run()).meta
              .changes ?? 0
          if (changes !== 1) throw new Error(`seed ${trace.seed} expire changed ${changes}`)
        } else if (step.action === 'rebind') {
          const server = await findMcpServerById(management, serverId)
          if (server === undefined) throw new Error(`seed ${trace.seed} lost the server`)
          await updateMcpServerStatement(management, {
            name: server.name,
            endpoint: server.endpoint,
            enabled: server.enabled,
            explicitlyDisabled: null,
            revision: server.revision + 1,
            catalogDigest: server.catalogDigest,
            iconDataUrl: server.iconDataUrl,
            syncEnabled: Boolean(server.syncEnabled),
            syncToolIdsJson: server.syncToolIdsJson,
            syncReadOnly: Boolean(server.syncReadOnly),
            catalogVersion: server.catalogVersion,
            updatedAt: now,
            serverId,
          }).run()
        } else if (step.action !== 'init' && step.action !== 'unchanged') {
          throw new Error(`seed ${trace.seed} unknown action ${step.action}`)
        }
        const listed = await listMcpOAuthTransactionsByServer(management, serverId)
        const row = listed.find((candidate) => candidate.transactionId === transactionId)
        const server = await findMcpServerById(management, serverId)
        if (row === undefined || server === undefined)
          throw new Error(`seed ${trace.seed} lost the callback`)
        expect(
          {
            phase: row.status === 'reauth_required' ? 'reauth' : row.status,
            sent: memory.sent,
            serverOk: server.revision === 1,
            claims: memory.claims,
          },
          `seed ${trace.seed} ${step.action}`,
        ).toEqual(model(step))
      }
    }
  }, 30_000)
})
