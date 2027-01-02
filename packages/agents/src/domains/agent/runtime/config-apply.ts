import { safeFailure } from '../../../shared/errors.ts'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { configure, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { AgentChange, Harness } from '@earendil-works/pi-durable'
import { createAgentModels } from '../../model-catalog/models.ts'
import { parseSettings } from '../../registry/config.ts'
import { SHARED_SPACES_KEY } from './config-store.ts'
import type { ManagementDb } from '../../registry/db.ts'
import { agentRowByObjectName } from '../../registry/registry.ts'
import { versionRow } from '../../registry/versions.ts'
import type { AgentSettings, ApplyResult } from '../../../protocol.ts'
import { narrowToolPermissions, type ToolPermissions } from './tool-permissions.ts'
import { isIdle } from './harness.ts'

export const CONFIG_VERSION_KEY = 'kodama:config-version'
export const APPLIED_SETTINGS_KEY = 'kodama:applied-settings'
export const PENDING_CONFIG_KEY = 'kodama:pending-config'
const AGENT_ID_KEY = 'kodama:agent-id'

export interface PushedConfig {
  introductionName?: string
  agentId: string
  version: number
  settings: AgentSettings
}

export interface ApplyDeps {
  storage: DurableObjectStorage
  harness: Harness
  change: (settings: AgentSettings) => AgentChange
  prepareSettings: (
    settings: AgentSettings,
  ) => Promise<{ install: () => void; rollback: () => void } | void>
  invalidateApprovals?: (settings: AgentSettings) => Promise<void>
  onApplied?: (settings: AgentSettings) => Promise<void>
  report: (agentId: string, version: number) => Promise<void>
}

export async function appliedVersion(storage: DurableObjectStorage): Promise<number> {
  return (await storage.get<number>(CONFIG_VERSION_KEY)) ?? 0
}

export function appliedSettings(storage: DurableObjectStorage): Promise<AgentSettings | undefined> {
  return storage.get<AgentSettings>(APPLIED_SETTINGS_KEY)
}

interface HeldConfig extends PushedConfig {
  ceiling?: ToolPermissions
}

export function toolSettings(storage: DurableObjectStorage): AgentSettings | undefined {
  const applied = storage.kv.get<AgentSettings>(APPLIED_SETTINGS_KEY)
  const held = storage.kv.get<HeldConfig>(PENDING_CONFIG_KEY)
  return applied && held
    ? { ...applied, ...narrowToolPermissions(applied, held.ceiling ?? held.settings) }
    : applied
}

async function hold(storage: DurableObjectStorage, pushed: PushedConfig): Promise<void> {
  const held = await storage.get<HeldConfig>(PENDING_CONFIG_KEY)
  if (held === undefined || held.version < pushed.version) {
    await storage.put(
      PENDING_CONFIG_KEY,
      held
        ? {
            ...pushed,
            ceiling: narrowToolPermissions(held.ceiling ?? held.settings, pushed.settings),
          }
        : pushed,
    )
  }
}

export async function applyOrHold(deps: ApplyDeps, pushed: PushedConfig): Promise<ApplyResult> {
  const applied = await appliedVersion(deps.storage)
  if (pushed.version <= applied) return { state: 'stale', appliedVersion: applied }
  await hold(deps.storage, pushed)
  if (!(await isIdle(deps.harness))) return { state: 'pending', appliedVersion: applied }
  return applyHeld(deps)
}

export async function applyPending(deps: ApplyDeps): Promise<ApplyResult> {
  const applied = await appliedVersion(deps.storage)
  const held = await deps.storage.get<PushedConfig>(PENDING_CONFIG_KEY)
  if (held === undefined) return { state: 'stale', appliedVersion: applied }
  if (held.version <= applied) {
    await deps.storage.delete(PENDING_CONFIG_KEY)
    return { state: 'stale', appliedVersion: applied }
  }
  if (!(await isIdle(deps.harness))) return { state: 'pending', appliedVersion: applied }
  return applyHeld(deps)
}

async function applyHeld(deps: ApplyDeps): Promise<ApplyResult> {
  const held = await deps.storage.get<PushedConfig>(PENDING_CONFIG_KEY)
  const applied = await appliedVersion(deps.storage)
  if (held === undefined) return { state: 'stale', appliedVersion: applied }
  try {
    const settings = parseSettings(createAgentModels(), held.settings)
    await applyAll(deps, { ...held, settings })
  } catch (error) {
    console.error(`Applying configuration version ${held.version} failed`, safeFailure(error))
    return { state: 'failed', appliedVersion: applied }
  }
  await deps.report(held.agentId, held.version).catch((error: unknown) => {
    console.error('Reporting the applied configuration failed', safeFailure(error))
  })
  return { state: 'applied', appliedVersion: held.version }
}

async function applyAll(
  deps: ApplyDeps,
  { agentId, version, settings, introductionName }: PushedConfig,
) {
  const prepared = await deps.prepareSettings(settings)
  try {
    await deps.storage.transaction(async (transaction) => {
      prepared?.install()
      await deps.invalidateApprovals?.(settings)
      const firstApply = ((await transaction.get<number>(CONFIG_VERSION_KEY)) ?? 0) === 0
      await transaction.put({
        [SHARED_SPACES_KEY]: [...settings.sharedSpaces],
        [APPLIED_SETTINGS_KEY]: settings,
        [AGENT_ID_KEY]: agentId,
        [CONFIG_VERSION_KEY]: version,
      })
      const held = await transaction.get<PushedConfig>(PENDING_CONFIG_KEY)
      if (held !== undefined && held.version <= version)
        await transaction.delete(PENDING_CONFIG_KEY)
      await deps.harness.commit(async (tx) => {
        await configure(tx, ROOT_CONVERSATION_ID, deps.change(settings))
        if (firstApply && introductionName) {
          await tx.appendEntry(ROOT_CONVERSATION_ID, {
            kind: 'kodama.introduction',
            data: { name: introductionName, description: settings.description ?? '' },
          })
        }
      }, BACKGROUND_CONTEXT)
    })
  } catch (error) {
    prepared?.rollback()
    throw error
  }
  await deps.onApplied?.(settings)
}

interface PullDeps {
  db: ManagementDb
  objectName: string
  parse: (value: unknown) => AgentSettings
}

export async function pullIfBehind(deps: ApplyDeps, pull: PullDeps): Promise<void> {
  const row = await agentRowByObjectName(pull.db, pull.objectName)
  if (row === undefined) return
  if (row.currentVersion <= (await appliedVersion(deps.storage))) return
  const stored = await versionRow(pull.db, row.agentId, row.currentVersion)
  if (stored === undefined) return
  const settings = pull.parse(JSON.parse(stored.settingsJson))
  await applyOrHold(deps, {
    agentId: row.agentId,
    version: stored.version,
    settings,
    ...(row.status === 'provisioning' &&
      row.kind === 'working' && { introductionName: row.displayName }),
  })
}
