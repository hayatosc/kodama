import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { STATUS_KEY } from '../domains/agent/runtime/guard.ts'
import { runBatch } from '../shared/reylo.ts'
import { uuidv7 } from '../shared/uuid.ts'
import { holdStatus, management, newAgentId } from '../testing/management.ts'
import { modelResponse } from '../testing/rpc.ts'
import { listAuditByTarget, updateAgentVersionsStatement } from '../testing/test-db.ts'
import { defaultAgentSettings } from '../domains/registry/config.ts'
import { managementDb } from '../domains/registry/db.ts'
import { createAgentModels } from '../domains/model-catalog/models.ts'
import { findAgentById, insertAgentStatement } from '../domains/registry/registry-db.ts'
import type { InsertAgentParams } from '../domains/registry/registry-db.ts'
import { findSettingJson } from '../domains/registry/settings.ts'
import { insertConfigVersionStatement } from '../domains/registry/versions.ts'
import { reconcileAgents } from './reconcile.ts'

afterEach(() => vi.restoreAllMocks())

function reconcile() {
  return reconcileAgents({
    env,
    db: managementDb(env.MANAGEMENT_DB),
    models: createAgentModels(),
    source: 'system',
    now: Date.now(),
  })
}

async function stuckAgents(count: number): Promise<string[]> {
  const rows: InsertAgentParams[] = Array.from({ length: count }, () => {
    const agentId = uuidv7(1)
    return {
      agentId,
      objectName: agentId,
      kind: 'working',
      displayName: 'stuck',
      slug: null,
      status: 'active',
      currentVersion: 1,
      createdAt: 1,
      updatedAt: 1,
    }
  })
  await runBatch(
    management,
    rows.map((row) => insertAgentStatement(management, row)),
  )
  return rows.map((row) => row.agentId).sort()
}

describe('reconcileAgents', () => {
  it('continues past a full failed batch and wraps without starving later agents', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const stuckIds = await stuckAgents(100)
    const agentId = await newAgentId(undefined, false)
    const settings = { ...defaultAgentSettings(env), systemPrompt: 'Reached at last' }
    await runBatch(management, [
      insertConfigVersionStatement(management, {
        agentId,
        version: 1,
        settingsJson: JSON.stringify(settings),
        schemaVersion: 1,
        source: 'system',
        comment: null,
        createdAt: Date.now(),
      }),
      updateAgentVersionsStatement(management, {
        agentId,
        currentVersion: 1,
        appliedVersion: 0,
      }),
    ])

    expect(await reconcile()).toEqual({ pushed: 100, behind: 100 })
    const cursor = () => findSettingJson(management, 'reconcile_cursor')
    expect(await cursor()).toBe(JSON.stringify(stuckIds.at(-1)))
    expect(await findAgentById(management, agentId)).toMatchObject({ appliedVersion: 0 })

    expect(await reconcile()).toEqual({ pushed: 100, behind: 99 })
    expect(await cursor()).toBe(JSON.stringify(stuckIds.at(-2)))
    const attemptedIds = [...stuckIds, ...stuckIds.slice(0, 99)]
    expect(errors.mock.calls).toEqual(
      attemptedIds.map((id) => [`Reconciling agent ${id} failed`, 'TypeError']),
    )

    const row = await findAgentById(management, agentId)
    expect(row).toMatchObject({ currentVersion: 1, appliedVersion: 1 })
    expect((await env.AGENTS.getByName(agentId).getConfig()).systemPrompt).toBe('Reached at last')
  }, 60_000)

  it('finishes an agent stuck in provisioning: its object and registry become active', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const agentId = await newAgentId()
    await holdStatus(agentId, 'provisioning')
    const status = async () => (await findAgentById(management, agentId))?.status

    for (let run = 0; run < 3 && (await status()) === 'provisioning'; run++) await reconcile()

    expect(await status()).toBe('active')
    expect(
      await runInDurableObject(env.AGENTS.getByName(agentId), (_instance, state) =>
        state.storage.kv.get(STATUS_KEY),
      ),
    ).toBe('active')
    const audits = await listAuditByTarget(management, { targetId: agentId })
    expect(audits.filter((row) => row.action === 'agent.activate')).toHaveLength(1)
  })
})
