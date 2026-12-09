/**
 * Applying configuration versions in the object: at once when idle, otherwise held until the object
 * is next idle. Versions are idempotent by number, and a version counts as applied only once every
 * part of it has succeeded.
 *
 * @see docs/agents.md — Applying versions
 *
 * @module
 */
import { safeFailure } from '../../lib/errors.ts'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { configure, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { AgentChange, Harness } from '@earendil-works/pi-durable'
import { createAgentModels } from '../../control-plane/models.ts'
import { parseSettings, SHARED_SPACES_KEY } from '../../control-plane/config.ts'
import type { ManagementDb } from '../../control-plane/db.ts'
import { agentRowByObjectName } from '../../control-plane/registry.service.ts'
import { versionRow } from '../../control-plane/versions.service.ts'
import type { AgentSettings, ApplyResult } from '../../protocol.ts'
import { narrowToolPermissions, type ToolPermissions } from './tool-permissions.ts'
import { isIdle } from './harness.ts'

/** The version the object has fully applied. */
export const CONFIG_VERSION_KEY = 'kodama:config-version'
/** The settings of that version. */
export const APPLIED_SETTINGS_KEY = 'kodama:applied-settings'
/** A version that arrived while the object was busy, or whose apply failed. */
export const PENDING_CONFIG_KEY = 'kodama:pending-config'
/** The registry ID of the agent, for reports. */
export const AGENT_ID_KEY = 'kodama:agent-id'

/** A version pushed to the object. */
export interface PushedConfig {
  agentId: string
  version: number
  settings: AgentSettings
}

/** What applying needs from the object. */
export interface ApplyDeps {
  storage: DurableObjectStorage
  harness: Harness
  /** How the settings become Pi's change; the memory agent has its own. */
  change: (settings: AgentSettings) => AgentChange
  /** Prepare external reads while idle; install local changes inside the transaction. */
  prepareSettings: (
    settings: AgentSettings,
  ) => Promise<{ install: () => void; rollback: () => void } | void>
  /** Retire stale approvals before installing the configuration that makes them invalid. */
  invalidateApprovals?: (settings: AgentSettings) => Promise<void>
  /** Record the applied version in the registry; a failure is left to reconciliation. */
  report: (agentId: string, version: number) => Promise<void>
}

/** The version this object has fully applied, or 0. */
export async function appliedVersion(storage: DurableObjectStorage): Promise<number> {
  return (await storage.get<number>(CONFIG_VERSION_KEY)) ?? 0
}

/** The settings this object has fully applied, if any. */
export function appliedSettings(storage: DurableObjectStorage): Promise<AgentSettings | undefined> {
  return storage.get<AgentSettings>(APPLIED_SETTINGS_KEY)
}

interface HeldConfig extends PushedConfig {
  /** Earlier held versions may already have withdrawn permissions restored by this version. */
  ceiling?: ToolPermissions
}

/** Applied settings with only the cumulative pending tool restrictions visible to call guards. */
export function toolSettings(storage: DurableObjectStorage): AgentSettings | undefined {
  const applied = storage.kv.get<AgentSettings>(APPLIED_SETTINGS_KEY)
  const held = storage.kv.get<HeldConfig>(PENDING_CONFIG_KEY)
  return applied && held
    ? { ...applied, ...narrowToolPermissions(applied, held.ceiling ?? held.settings) }
    : applied
}

/** Hold `pushed` unless a newer version is held already. */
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

/**
 * Apply `pushed` now if the object is idle, else hold it for the next idle moment.
 *
 * @remarks
 * Run it in the object's serial queue, together with admissions, so no input is admitted between
 * the idle check and the apply. A failed apply stays held, so it is retried.
 */
export async function applyOrHold(deps: ApplyDeps, pushed: PushedConfig): Promise<ApplyResult> {
  const applied = await appliedVersion(deps.storage)
  if (pushed.version <= applied) return { state: 'stale', appliedVersion: applied }
  await hold(deps.storage, pushed)
  if (!(await isIdle(deps.harness))) return { state: 'pending', appliedVersion: applied }
  return applyHeld(deps)
}

/**
 * Apply the held version, if any, while idle.
 *
 * @remarks
 * Called on the idle path, which already runs in the serial queue; entering the queue again from
 * there would wait on itself.
 */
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
    // A deployment can retire a model while its version is held in object storage.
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

/**
 * Every part of one version, then the version number with the settings it describes. A failure
 * before the last write leaves the previous version recorded and the held one in place.
 */
async function applyAll(deps: ApplyDeps, { agentId, version, settings }: PushedConfig) {
  const prepared = await deps.prepareSettings(settings)
  try {
    // Pi, approval rows and version keys share this object's SQLite. Commit the Pi change last
    // so its in-memory configuration is published only after the other writes can succeed.
    await deps.storage.transaction(async (transaction) => {
      prepared?.install()
      await deps.invalidateApprovals?.(settings)
      await transaction.put({
        [SHARED_SPACES_KEY]: [...settings.sharedSpaces],
        [APPLIED_SETTINGS_KEY]: settings,
        [AGENT_ID_KEY]: agentId,
        [CONFIG_VERSION_KEY]: version,
      })
      const held = await transaction.get<PushedConfig>(PENDING_CONFIG_KEY)
      if (held !== undefined && held.version <= version)
        await transaction.delete(PENDING_CONFIG_KEY)
      await deps.harness.commit(
        (tx) => configure(tx, ROOT_CONVERSATION_ID, deps.change(settings)),
        BACKGROUND_CONTEXT,
      )
    })
  } catch (error) {
    prepared?.rollback()
    throw error
  }
}

/** What catching up with the registry needs, besides applying. */
export interface PullDeps {
  db: ManagementDb
  objectName: string
  /** Validate stored settings as they are applied. */
  parse: (value: unknown) => AgentSettings
}

/**
 * Catch up with the registry when the harness opens: if the desired version is newer than the one
 * applied here, apply it or hold it. Lost pushes are recovered this way, and by reconciliation.
 *
 * @remarks
 * An object the registry does not know, such as one a test reaches directly, keeps what it has.
 */
export async function pullIfBehind(deps: ApplyDeps, pull: PullDeps): Promise<void> {
  const row = await agentRowByObjectName(pull.db, pull.objectName)
  if (row === undefined) return
  if (row.currentVersion <= (await appliedVersion(deps.storage))) return
  const stored = await versionRow(pull.db, row.agentId, row.currentVersion)
  if (stored === undefined) return
  const settings = pull.parse(JSON.parse(stored.settingsJson))
  await applyOrHold(deps, { agentId: row.agentId, version: stored.version, settings })
}
