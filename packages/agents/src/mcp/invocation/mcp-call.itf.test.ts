/**
 * Replays Quint's MCP call-gate traces against the grant SQL and the pin.
 *
 * A call is allowed when this agent still has an active grant and the applied
 * selection is still pinned. Reconnect after revoke is a new active row.
 *
 * @module
 */
import { describe, expect, it } from 'vite-plus/test'
import { insertCredentialStatement } from '../../credentials/vault.repository.ts'
import { findCredentialById } from '../../credentials/vault.repository.ts'
import { insertCredentialGrantIgnoreStatement } from '../../credentials/grants.repository.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import callTraces from '../../testing/itf-traces/mcp-call.json'
import { itfBoolean, itfNumber, itfString, readReplayTraces } from '../../testing/itf.ts'
import type { ItfStep } from '../../testing/itf.ts'
import { management, newAgentId } from '../../testing/management.ts'
import { findMcpGrantedCredential } from '../registration/catalog.repository.ts'
import {
  deleteCredentialGrantsByCredentialStatement,
  eraseMcpSecretRow,
  markMcpAuthFailure,
} from '../authorization/vault.repository.ts'

const traces = readReplayTraces(callTraces)
const serverId = 'replay.example'

function model(step: ItfStep) {
  return {
    grant: itfString(step, 'grant'),
    pinned: itfBoolean(step, 'pinned'),
    calls: itfNumber(step, 'calls'),
    illegal: itfBoolean(step, 'illegal'),
  }
}

describe('MCP call grant ITF replay', () => {
  it('matches the grant and the pin after every step', async () => {
    const agentId = await newAgentId()
    for (const trace of traces) {
      let credentialId: string | undefined
      let pinned = false
      let calls = 0
      for (const step of trace.steps) {
        if (step.action === 'grantActive') {
          credentialId = uuidv7()
          await insertCredentialStatement(management, {
            credentialId,
            kind: 'mcp_oauth',
            purpose: 'mcp_server',
            provider: serverId,
            status: 'active',
            revision: 1,
            ciphertext: 'cipher',
            iv: 'iv',
            wrappedDek: 'dek',
            wrapIv: 'wrap',
            fingerprint: 'fingerprint',
            last4: '0000',
            createdAt: 1_000_000,
            expiresAt: null,
          }).run()
          await insertCredentialGrantIgnoreStatement(management, credentialId, agentId).run()
          pinned = true
        } else if (step.action === 'revoke') {
          if (credentialId === undefined) throw new Error(`seed ${trace.seed} revoke has no grant`)
          await deleteCredentialGrantsByCredentialStatement(management, credentialId).run()
          await eraseMcpSecretRow(management, credentialId, 1_000_000)
          pinned = false
        } else if (step.action === 'reauth') {
          if (credentialId === undefined) throw new Error(`seed ${trace.seed} reauth has no grant`)
          const row = await findCredentialById(management, credentialId)
          if (row === undefined) throw new Error(`seed ${trace.seed} reauth lost the row`)
          await markMcpAuthFailure(management, {
            reason: 'reauth_required',
            credentialId,
            serverId,
            revision: row.revision,
          })
        } else if (step.action === 'unpin') {
          pinned = false
        } else if (step.action === 'call') {
          const granted =
            credentialId === undefined
              ? undefined
              : await findMcpGrantedCredential(management, agentId, credentialId, serverId)
          if (pinned && granted !== undefined) calls += 1
          else throw new Error(`seed ${trace.seed} code refused the call`)
        } else if (step.action !== 'init' && step.action !== 'unchanged') {
          throw new Error(`seed ${trace.seed} unknown action ${step.action}`)
        }
        const row =
          credentialId === undefined
            ? undefined
            : await findCredentialById(management, credentialId)
        const grant =
          row === undefined ? 'none' : row.status === 'needs_reauth' ? 'reauth' : row.status
        expect(
          { grant, pinned, calls, illegal: false },
          `seed ${trace.seed} ${step.action}`,
        ).toEqual(model(step))
      }
    }
  }, 30_000)
})
