import type { AgentEnv } from '../../env.ts'
import { managementDb } from '../registry/db.ts'
import { currentSettingsByAgentIds, listRegistryAgents } from '../registry/registry-db.ts'
import type { LocalDb } from '../object-storage/db.ts'
import {
  cancelWorkspaceRoute,
  claimWorkspaceRoute,
  planWorkspaceRoute,
  workspaceMessageById,
  workspacePromptMessages,
  workspaceRoute,
  workspaceSnapshot,
} from './storage/workspace.ts'
import type { WorkspaceState, WorkspaceTurnRecord } from './types.ts'

const ROUTE_RETRY_MS = 5_000

function descriptionFromSettings(json: string): string {
  try {
    const parsed: unknown = JSON.parse(json)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'description' in parsed &&
      typeof parsed.description === 'string'
    ) {
      return parsed.description.slice(0, 500)
    }
  } catch {
    return ''
  }
  return ''
}

function parseRouteSelection(
  text: string,
  candidates: readonly string[],
): { primaryAgentId: string; optionalAgentId?: string } | undefined {
  const match = text.match(/\{[\s\S]*\}/u)
  if (match === null) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(match[0])
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || !('primaryAgentId' in parsed)) {
    return undefined
  }
  if (typeof parsed.primaryAgentId !== 'string' || !candidates.includes(parsed.primaryAgentId)) {
    return undefined
  }
  const optionalValue = 'optionalAgentId' in parsed ? parsed.optionalAgentId : null
  if (optionalValue !== null && optionalValue !== undefined) {
    if (
      typeof optionalValue !== 'string' ||
      optionalValue === parsed.primaryAgentId ||
      !candidates.includes(optionalValue)
    ) {
      return undefined
    }
    return { primaryAgentId: parsed.primaryAgentId, optionalAgentId: optionalValue }
  }
  return { primaryAgentId: parsed.primaryAgentId }
}

interface WorkspaceRoutingDeps {
  ctx: DurableObjectState
  env: AgentEnv
  local: Promise<LocalDb>
  publishRoute: (workspaceId: string, messageId: string, active: boolean) => void
  publishTurn: (workspaceId: string, turn: WorkspaceTurnRecord) => void
  project: (state: WorkspaceState) => Promise<void>
}

export class WorkspaceRouting {
  readonly #deps: WorkspaceRoutingDeps
  readonly #running = new Set<string>()

  constructor(deps: WorkspaceRoutingDeps) {
    this.#deps = deps
  }

  async run(messageId: string): Promise<void> {
    if (this.#running.has(messageId)) return
    this.#running.add(messageId)
    const db = await this.#deps.local
    try {
      const route = workspaceRoute(db, messageId)
      if (route === undefined || route.state !== 'selecting') return
      const state = workspaceSnapshot(db)
      if (state.status !== 'active') return
      const trigger = workspaceMessageById(db, messageId)
      if (trigger === undefined) return
      if (!claimWorkspaceRoute(db, messageId, Date.now())) return
      const management = managementDb(this.#deps.env.MANAGEMENT_DB)
      const activeRows = await listRegistryAgents(management, {
        kind: 'working',
        status: 'active',
      })
      const activeById = new Map(activeRows.map((row) => [row.agentId, row]))
      const candidates = route.candidates.filter(
        (agentId) =>
          state.memberIds.includes(agentId) &&
          activeById.has(agentId) &&
          state.participations[agentId] !== 'mentioned' &&
          route.generations[agentId] === state.memberGenerations[agentId],
      )
      const [firstCandidate] = candidates
      if (firstCandidate === undefined) {
        cancelWorkspaceRoute(db, messageId, Date.now())
        this.#deps.publishRoute(state.workspaceId, messageId, false)
        return
      }
      let selection: { primaryAgentId: string; optionalAgentId?: string } = {
        primaryAgentId: firstCandidate,
      }
      try {
        const settingsByAgent = await currentSettingsByAgentIds(management, candidates)
        const handoffRows = await listRegistryAgents(management, {
          kind: 'working',
          status: 'active',
        })
        const handoffActive = new Map(handoffRows.map((row) => [row.agentId, row]))
        const handoffRoute = workspaceRoute(db, messageId)
        const handoffState = workspaceSnapshot(db)
        if (handoffRoute?.state !== 'planning' || handoffState.status !== 'active') {
          this.#deps.publishRoute(state.workspaceId, messageId, false)
          return
        }
        const handoffCandidates = handoffRoute.candidates.filter(
          (agentId) =>
            handoffState.memberIds.includes(agentId) &&
            handoffActive.has(agentId) &&
            handoffState.participations[agentId] !== 'mentioned' &&
            handoffRoute.generations[agentId] === handoffState.memberGenerations[agentId],
        )
        const handoffExecutor = handoffCandidates.includes(firstCandidate)
          ? firstCandidate
          : handoffCandidates[0]
        if (handoffExecutor === undefined) {
          cancelWorkspaceRoute(db, messageId, Date.now())
          this.#deps.publishRoute(state.workspaceId, messageId, false)
          return
        }
        const handoffTrigger = workspaceMessageById(db, messageId) ?? trigger
        const members = handoffCandidates.map((agentId) => {
          const row = handoffActive.get(agentId)
          if (row === undefined) throw new Error('Missing route candidate')
          const settingsJson = settingsByAgent.get(agentId)
          return {
            agentId,
            displayName: row.displayName,
            description: settingsJson === undefined ? '' : descriptionFromSettings(settingsJson),
            participation: handoffState.participations[agentId] ?? 'normal',
            status: row.status,
          }
        })
        const recentMessages = workspacePromptMessages(
          db,
          handoffTrigger.seq,
          handoffTrigger.messageId,
          8,
        ).map((message) => ({
          seq: message.seq,
          actorKind: message.actorKind,
          actorName: message.actorDisplayName,
          content: message.content.slice(0, 500),
        }))
        const response = await this.#deps.env.AGENTS.getByName(handoffExecutor).workspaceRoute({
          workspaceId: handoffState.workspaceId,
          messageId,
          workspaceName: handoffState.name,
          instructions: handoffState.instructions,
          content: handoffTrigger.content,
          recentMessages,
          members,
        })
        if (response.stopReason !== 'error' && response.stopReason !== 'aborted') {
          const parsed = parseRouteSelection(response.text, handoffCandidates)
          selection = parsed ?? { primaryAgentId: handoffExecutor }
        } else {
          selection = { primaryAgentId: handoffExecutor }
        }
      } catch {
        selection = { primaryAgentId: firstCandidate }
      }
      const latestActive = new Set(
        (await listRegistryAgents(management, { kind: 'working', status: 'active' })).map(
          (row) => row.agentId,
        ),
      )
      const currentRoute = workspaceRoute(db, messageId)
      const latest = workspaceSnapshot(db)
      if (currentRoute?.state !== 'planning' || latest.status !== 'active') {
        this.#deps.publishRoute(latest.workspaceId, messageId, false)
        return
      }
      const eligibleCandidates = route.candidates.filter(
        (agentId) =>
          latestActive.has(agentId) &&
          latest.memberIds.includes(agentId) &&
          latest.participations[agentId] !== 'mentioned' &&
          route.generations[agentId] === latest.memberGenerations[agentId],
      )
      const primary = eligibleCandidates.includes(selection.primaryAgentId)
        ? selection.primaryAgentId
        : eligibleCandidates[0]
      if (primary === undefined) {
        cancelWorkspaceRoute(db, messageId, Date.now())
        this.#deps.publishRoute(latest.workspaceId, messageId, false)
        return
      }
      const optional =
        selection.optionalAgentId !== undefined &&
        selection.optionalAgentId !== primary &&
        eligibleCandidates.includes(selection.optionalAgentId)
          ? selection.optionalAgentId
          : undefined
      const turns = planWorkspaceRoute(db, {
        messageId,
        primaryAgentId: primary,
        ...(optional === undefined ? {} : { optionalAgentId: optional }),
        createdAt: Date.now(),
      })
      for (const turn of turns) this.#deps.publishTurn(latest.workspaceId, turn)
      this.#deps.publishRoute(latest.workspaceId, messageId, false)
      await this.#deps.project(workspaceSnapshot(db))
      if (turns.length > 0) await this.#deps.ctx.storage.setAlarm(Date.now())
    } catch (error) {
      const retryAt = Date.now() + ROUTE_RETRY_MS
      const scheduled = await this.#deps.ctx.storage.getAlarm()
      if (scheduled === null || scheduled > retryAt) await this.#deps.ctx.storage.setAlarm(retryAt)
      throw error
    } finally {
      this.#running.delete(messageId)
    }
  }

  async recoverPlanning(messageId: string): Promise<void> {
    if (this.#running.has(messageId)) return
    this.#running.add(messageId)
    try {
      const db = await this.#deps.local
      const route = workspaceRoute(db, messageId)
      if (route === undefined || route.state !== 'planning') return
      const active = new Set(
        (
          await listRegistryAgents(this.#deps.env.MANAGEMENT_DB, {
            kind: 'working',
            status: 'active',
          })
        ).map((row) => row.agentId),
      )
      const currentRoute = workspaceRoute(db, messageId)
      const state = workspaceSnapshot(db)
      if (currentRoute?.state !== 'planning' || state.status !== 'active') {
        this.#deps.publishRoute(state.workspaceId, messageId, false)
        return
      }
      const primary = currentRoute.candidates.find(
        (agentId) =>
          state.memberIds.includes(agentId) &&
          active.has(agentId) &&
          state.participations[agentId] !== 'mentioned' &&
          currentRoute.generations[agentId] === state.memberGenerations[agentId],
      )
      if (primary === undefined) {
        cancelWorkspaceRoute(db, messageId, Date.now())
        this.#deps.publishRoute(state.workspaceId, messageId, false)
        return
      }
      const turns = planWorkspaceRoute(db, {
        messageId,
        primaryAgentId: primary,
        createdAt: Date.now(),
      })
      for (const turn of turns) this.#deps.publishTurn(state.workspaceId, turn)
      this.#deps.publishRoute(state.workspaceId, messageId, false)
      await this.#deps.project(workspaceSnapshot(db))
      if (turns.length > 0) await this.#deps.ctx.storage.setAlarm(Date.now())
    } catch (error) {
      const retryAt = Date.now() + ROUTE_RETRY_MS
      const scheduled = await this.#deps.ctx.storage.getAlarm()
      if (scheduled === null || scheduled > retryAt) await this.#deps.ctx.storage.setAlarm(retryAt)
      throw error
    } finally {
      this.#running.delete(messageId)
    }
  }
}
