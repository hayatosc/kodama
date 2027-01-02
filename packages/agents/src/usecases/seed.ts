import { memoryAgentSettings } from '../domains/memory/curator-host/config.ts'
import { memoryAgentPreset } from '../domains/registry/presets/memory-agent.ts'
import type { MemoryModelEnv } from '../env.ts'
import { requireProviderCredential } from '../domains/credentials/validation.ts'
import { listProviderCredentials } from '../domains/credentials/vault-db.ts'

import { isConstraintError } from '../shared/errors.ts'
import { runBatch } from '../shared/reylo.ts'
import { MEMORY_AGENT_ID, MEMORY_AGENT_NAME } from '../domains/memory/jobs.ts'
import type { AgentSettings, ConfigVersion, SeedResult } from '../protocol.ts'
import { auditStatement } from '../domains/registry/audit.ts'
import { ensureMainAgent } from '../domains/registry/main-agent.ts'
import { parseSettings, SETTINGS_SCHEMA_VERSION } from '../domains/registry/config.ts'
import { installationId } from '../domains/registry/settings.ts'
import { insertAgentStatement, providerWriteFence } from '../domains/registry/registry-db.ts'
import { findAgentById, findAgentBySlug } from '../domains/registry/registry-db.ts'
import { agentRowByObjectName } from '../domains/registry/registry.ts'
import { insertConfigVersionStatement } from '../domains/registry/versions.ts'
import {
  createAgent,
  getConfig,
  migrateConfigMetadata,
  pushDesired,
  renameAgent,
} from '../domains/registry/agents.ts'
import type { ManagementCall } from '../domains/registry/call.ts'
import { firstAgentSettings } from '../domains/registry/presets/first-agent.ts'

export const FIRST_AGENT_SLUG = 'assistant'
const LEGACY_MEMORY_AGENT_DISPLAY_NAME = 'Memory agent'

/** The providers named by the default-model bindings. */
export function seedProviders(env: MemoryModelEnv): string[] {
  return [
    ...new Set([memoryAgentSettings(env).model.provider, firstAgentSettings(env).model.provider]),
  ]
}

/**
 * The model seed should store. A configured preferred provider must still name a real model.
 * Anything else uses a provider that already has a credential, preferring the installation's
 * default model id when that provider has it.
 */
async function resolveSeedModel(
  call: ManagementCall,
  preferred: { provider: string; modelId: string },
): Promise<{ provider: string; modelId: string }> {
  const active = new Set(
    (await listProviderCredentials(call.db))
      .filter((row) => row.status === 'active')
      .map((row) => row.provider),
  )
  if (active.has(preferred.provider)) {
    if (call.models.getModel(preferred.provider, preferred.modelId) === undefined)
      throw new TypeError(`Unknown model: ${preferred.provider}/${preferred.modelId}`)
    return preferred
  }
  const hints = [call.env.DEFAULT_MODEL_ID, call.env.MEMORY_MODEL_ID]
  for (const provider of [...active].sort()) {
    const modelId =
      hints.find((id) => id !== '' && call.models.getModel(provider, id) !== undefined) ??
      call.models.getModels(provider).find((model) => call.models.getModel(provider, model.id))?.id
    if (modelId) return { provider, modelId }
  }
  throw new TypeError('credential_unavailable: configure a provider before starting')
}

/**
 * Make sure the installation's starting rows exist: the installation ID, the memory agent with its
 * version 1, and the first agent. Idempotent: later calls write nothing new, and an agent renamed
 * or reconfigured since keeps its changes.
 */
export async function seed(call: ManagementCall): Promise<SeedResult> {
  const { db, env, now } = call
  const existingMemory = await agentRowByObjectName(db, MEMORY_AGENT_NAME)
  const mainId = await ensureMainAgent(db, now)
  const existingFirst =
    mainId === undefined
      ? await findAgentBySlug(db, FIRST_AGENT_SLUG)
      : await findAgentById(db, mainId)
  let initialSettings: AgentSettings | undefined
  let firstSettings = firstAgentSettings(env)
  if (!existingMemory || !existingFirst) {
    // Prefer the configured default, then any provider that already has a credential.
    const memoryModel = await resolveSeedModel(call, memoryAgentSettings(env).model)
    const firstModel = await resolveSeedModel(call, firstSettings.model)
    if (!existingMemory)
      initialSettings = parseSettings(call.models, {
        ...memoryAgentSettings(env),
        model: memoryModel,
      })
    if (!existingFirst) {
      firstSettings = parseSettings(call.models, { ...firstSettings, model: firstModel })
      await requireProviderCredential(db, firstSettings.model.provider)
    }
    if (initialSettings) await requireProviderCredential(db, initialSettings.model.provider)
  }
  const installId = await installationId(db, now)

  if (initialSettings) {
    try {
      await runBatch(db, [
        ...(initialSettings ? providerWriteFence(db, initialSettings.model.provider) : []),
        insertAgentStatement(db, {
          agentId: MEMORY_AGENT_ID,
          objectName: MEMORY_AGENT_NAME,
          kind: 'dedicated',
          displayName: memoryAgentPreset.displayName,
          slug: null,
          status: 'active',
          currentVersion: 1,
          createdAt: now,
          updatedAt: now,
        }),
        insertConfigVersionStatement(db, {
          agentId: MEMORY_AGENT_ID,
          version: 1,
          settingsJson: JSON.stringify(initialSettings),
          schemaVersion: SETTINGS_SCHEMA_VERSION,
          source: 'system',
          comment: 'seed',
          createdAt: now,
        }),
        auditStatement(db, {
          opId: `system.seed:${installId}`,
          at: now,
          source: 'system',
          action: 'system.seed',
          targetKind: 'system',
          targetId: installId,
          detail: { memoryAgentId: MEMORY_AGENT_ID },
        }),
      ])
    } catch (error) {
      if (!isConstraintError(error)) throw error
      if (!(await agentRowByObjectName(db, MEMORY_AGENT_NAME))) {
        if (initialSettings) await requireProviderCredential(db, initialSettings.model.provider)
        throw error
      }
    }
  } else if (existingMemory) {
    await reconcileMemoryPreset(
      call,
      existingMemory.displayName,
      await getConfig(call, MEMORY_AGENT_ID),
    )
  }
  await createAgent(
    call,
    {
      requestId: 'seed',
      displayName: 'Kodama',
      slug: FIRST_AGENT_SLUG,
      settings: firstSettings,
    },
    true,
  )
  if (mainId === undefined) await ensureMainAgent(db, now)
  await pushDesired(call, MEMORY_AGENT_ID)
  return { installId, memoryAgentId: MEMORY_AGENT_ID }
}

export async function reconcileMemoryPreset(
  call: ManagementCall,
  displayName: string,
  currentMemory: ConfigVersion,
) {
  if (currentMemory.settings.preset === undefined) {
    const systemCall: ManagementCall = { ...call, source: 'system' }
    if (displayName === LEGACY_MEMORY_AGENT_DISPLAY_NAME) {
      await renameAgent(
        systemCall,
        MEMORY_AGENT_ID,
        {
          displayName: memoryAgentPreset.displayName,
        },
        displayName,
      )
    }
    return migrateConfigMetadata(systemCall, MEMORY_AGENT_ID, {
      requestId: `seed:memory-agent-preset:v${currentMemory.version}`,
      expectedVersion: currentMemory.version,
      settings: {
        ...currentMemory.settings,
        preset: { id: memoryAgentPreset.id, version: memoryAgentPreset.version },
      },
      comment: 'Backfill memory-agent preset',
    })
  }
}
