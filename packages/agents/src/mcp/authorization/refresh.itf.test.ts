/**
 * Replays Quint's refresh-fence traces against the credential lease SQL.
 *
 * `sent` and `exchanges` are the caller's memory around `authorizeMcp`. The
 * columns are the status, the lease, and the revision a save advances.
 *
 * @module
 */
import { describe, expect, it } from 'vite-plus/test'
import {
  findCredentialById,
  insertCredentialStatement,
} from '../../credentials/vault.repository.ts'
import type { CredentialRow } from '../../credentials/vault.repository.ts'
import { releaseCredentialLease } from '../../credentials/vault.repository.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import refreshTraces from '../../testing/itf-traces/oauth-refresh.json'
import { itfBoolean, itfNumber, itfString, readReplayTraces } from '../../testing/itf.ts'
import type { ItfStep } from '../../testing/itf.ts'
import { management } from '../../testing/management.ts'
import {
  claimMcpCredentialLease,
  eraseMcpSecretRow,
  markMcpCredentialNeedsReauth,
  markMcpCredentialsStaleLease,
  saveMcpCredentialRefresh,
} from './vault.repository.ts'

const traces = readReplayTraces(refreshTraces)

function model(step: ItfStep) {
  return {
    status: itfString(step, 'status'),
    lease: itfString(step, 'lease'),
    fresh: itfBoolean(step, 'fresh'),
    sent: itfBoolean(step, 'sent'),
    exchanges: itfNumber(step, 'exchanges'),
    rotations: itfNumber(step, 'rotations'),
  }
}

describe('OAuth refresh ITF replay', () => {
  it('matches the credential row after every step', async () => {
    for (const trace of traces) {
      const credentialId = uuidv7()
      const clock = { at: 1_000_000 }
      const memory = { sent: false, exchanges: 0 }
      await insertCredentialStatement(management, {
        credentialId,
        kind: 'mcp_oauth',
        purpose: 'mcp_server',
        provider: 'replay.example',
        status: 'active',
        revision: 1,
        ciphertext: 'cipher',
        iv: 'iv',
        wrappedDek: 'dek',
        wrapIv: 'wrap',
        fingerprint: 'fingerprint',
        last4: '0000',
        createdAt: clock.at,
        expiresAt: null,
      }).run()
      for (const step of trace.steps) {
        const before = await findCredentialById(management, credentialId)
        if (before === undefined) throw new Error(`seed ${trace.seed} lost the row`)
        if (step.action === 'claim') {
          const changes = await claimMcpCredentialLease(management, {
            leaseId: crypto.randomUUID(),
            leaseExpiresAt: clock.at + 30_000,
            credentialId,
            revision: before.revision,
          })
          if (changes !== 1) throw new Error(`seed ${trace.seed} claim changed ${changes}`)
        } else if (step.action === 'expire') {
          if (before.leaseExpiresAt === null) throw new Error(`seed ${trace.seed} has no lease`)
          clock.at = before.leaseExpiresAt
        } else if (step.action === 'send') {
          memory.sent = true
          memory.exchanges += 1
        } else if (step.action === 'save') {
          if (before.leaseId === null) throw new Error(`seed ${trace.seed} save has no lease`)
          const changes = await saveMcpCredentialRefresh(management, {
            ciphertext: 'cipher',
            iv: 'iv',
            wrappedDek: 'dek',
            wrapIv: 'wrap',
            nextRevision: before.revision + 1,
            expiresAt: null,
            fingerprint: 'fingerprint',
            credentialId,
            revision: before.revision,
            leaseId: before.leaseId,
          })
          if (changes !== 1) throw new Error(`seed ${trace.seed} save changed ${changes}`)
          memory.sent = false
        } else if (step.action === 'needsReauth') {
          if (before.leaseId === null) throw new Error(`seed ${trace.seed} reauth has no lease`)
          await markMcpCredentialNeedsReauth(management, {
            reason: 'reauth_required',
            credentialId,
            revision: before.revision,
            leaseId: before.leaseId,
          })
          memory.sent = false
        } else if (step.action === 'release') {
          if (before.leaseId === null) throw new Error(`seed ${trace.seed} release has no lease`)
          await releaseCredentialLease(management, credentialId, before.leaseId)
          memory.sent = false
        } else if (step.action === 'stale') {
          if (before.leaseId === null) throw new Error(`seed ${trace.seed} stale has no lease`)
          await markMcpCredentialsStaleLease(
            management,
            credentialId,
            before.revision,
            before.leaseId,
          )
          memory.sent = false
        } else if (step.action === 'revoke') {
          await eraseMcpSecretRow(management, credentialId, clock.at)
          memory.sent = false
        } else if (step.action !== 'init' && step.action !== 'unchanged') {
          throw new Error(`seed ${trace.seed} unknown action ${step.action}`)
        }
        const row = await findCredentialById(management, credentialId)
        if (row === undefined) throw new Error(`seed ${trace.seed} lost the row`)
        expect(observed(row, clock.at, memory), `seed ${trace.seed} ${step.action}`).toEqual(
          model(step),
        )
      }
    }
  }, 30_000)
})

function observed(row: CredentialRow, clock: number, memory: { sent: boolean; exchanges: number }) {
  const fresh = row.leaseId === null || (row.leaseExpiresAt !== null && clock < row.leaseExpiresAt)
  return {
    status: row.status === 'needs_reauth' ? 'reauth' : row.status,
    lease: row.leaseId === null ? 'none' : 'held',
    fresh,
    sent: memory.sent,
    exchanges: memory.exchanges,
    rotations: row.revision - 1,
  }
}
