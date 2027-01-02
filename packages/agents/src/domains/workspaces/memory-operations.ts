import type { AgentEnv } from '../../env.ts'
import { managementDb } from '../registry/db.ts'
import { parseStoredSettings } from '../registry/config.ts'
import {
  currentSettingsByAgentIds,
  findAgentById,
  listRegistryAgents,
} from '../registry/registry-db.ts'
import type { LocalDb } from '../object-storage/db.ts'
import {
  workspaceEvidenceMeta as readWorkspaceEvidenceMeta,
  readWorkspaceEvidenceQuote,
  readWorkspaceExtractionEntries,
  workspaceMessageById,
  workspaceSnapshot,
  workspaceState,
} from './storage/workspace.ts'
import type { WorkspaceAgentMap } from './views.ts'
import type {
  WorkspaceEvidenceSource,
  WorkspaceExtractionContext,
  WorkspaceExtractionPage,
} from './types.ts'

interface WorkspaceMemoryOperationsDeps {
  env: AgentEnv
  local: Promise<LocalDb>
  beforeMutation: () => Promise<void>
  agentMap: () => Promise<WorkspaceAgentMap>
}

export function createWorkspaceMemoryOperations(deps: WorkspaceMemoryOperationsDeps) {
  async function readEntries(request: {
    after: number
    limit: number
    throughEntry?: number
  }): Promise<WorkspaceExtractionPage> {
    await deps.beforeMutation()
    return readWorkspaceExtractionEntries(await deps.local, request)
  }

  async function extractionContext(): Promise<WorkspaceExtractionContext> {
    const state = workspaceSnapshot(await deps.local)
    const agents = await deps.agentMap()
    const settings = await memberSettings(state.memberIds)
    const sharedSpaces = [...(settings.values().next().value?.sharedSpaces ?? [])].filter((space) =>
      state.memberIds.every((agentId) => {
        const entry = settings.get(agentId)
        return entry !== undefined && entry.sharedSpaces.includes(space)
      }),
    )
    return {
      workspaceId: state.workspaceId,
      status: state.status,
      extracts: state.memberIds.some(
        (agentId) =>
          agents.get(agentId)?.status === 'active' && settings.get(agentId)?.extract === true,
      ),
      name: state.name,
      instructions: state.instructions,
      sharedSpaces,
      members: state.memberIds.map((agentId) => {
        const row = agents.get(agentId)
        return {
          agentId,
          displayName: row?.displayName ?? agentId,
          status: row?.status ?? 'unknown',
          participation: state.participations[agentId] ?? 'normal',
        }
      }),
    }
  }

  async function memberSettings(
    memberIds: readonly string[],
  ): Promise<Map<string, { sharedSpaces: string[]; extract: boolean }>> {
    const rows = await currentSettingsByAgentIds(managementDb(deps.env.MANAGEMENT_DB), memberIds)
    const result = new Map<string, { sharedSpaces: string[]; extract: boolean }>()
    for (const agentId of memberIds) {
      const json = rows.get(agentId)
      if (json === undefined) continue
      try {
        const settings = parseStoredSettings(JSON.parse(json))
        result.set(agentId, {
          sharedSpaces: settings.sharedSpaces,
          extract: settings.memoryPolicy.extract,
        })
      } catch {
        continue
      }
    }
    return result
  }

  async function evidenceMeta(request: {
    from: number
    to: number
  }): Promise<WorkspaceEvidenceSource | undefined> {
    return readWorkspaceEvidenceMeta(await deps.local, request)
  }

  async function sourceQuote(request: {
    scope: string
    from: number
    to: number
    messageId?: string
  }): Promise<
    { quote: string; conversationName: string; seq: number; messageId: string } | undefined
  > {
    const db = await deps.local
    const state = workspaceState(db)
    if (state === undefined || state.status !== 'active') return undefined
    const scope = request.scope
    if (scope.startsWith('agent:')) {
      const ownerId = scope.slice('agent:'.length)
      if (!state.memberIds.includes(ownerId)) return undefined
      const owner = await findAgentById(managementDb(deps.env.MANAGEMENT_DB), ownerId)
      if (
        owner === undefined ||
        owner.kind !== 'working' ||
        !['active', 'pausing', 'paused', 'archived'].includes(owner.status)
      ) {
        return undefined
      }
    } else if (scope.startsWith('shared:')) {
      const extraction = await extractionContext()
      if (!extraction.sharedSpaces.includes(scope.slice('shared:'.length))) return undefined
    } else if (scope !== `workspace:${state.workspaceId}`) {
      return undefined
    }
    const current = workspaceState(db)
    if (
      current === undefined ||
      current.status !== 'active' ||
      current.workspaceId !== state.workspaceId ||
      current.revision !== state.revision
    ) {
      return undefined
    }
    if (scope.startsWith('agent:') && !current.memberIds.includes(scope.slice('agent:'.length))) {
      return undefined
    }
    const meta = readWorkspaceEvidenceMeta(db, { from: request.from, to: request.to })
    if (
      meta === undefined ||
      (request.messageId !== undefined && meta.messageId !== request.messageId)
    ) {
      return undefined
    }
    const quote = readWorkspaceEvidenceQuote(db, {
      from: request.from,
      to: request.to,
      messageId: meta.messageId,
    })
    if (quote === undefined) return undefined
    return {
      quote: quote.content.slice(0, 300),
      conversationName: current.name,
      seq: quote.seq,
      messageId: quote.messageId,
    }
  }

  async function curationAllowed(request: {
    scope: string
    from: number
    to: number
  }): Promise<boolean> {
    const db = await deps.local
    const state = workspaceState(db)
    if (state === undefined || state.status !== 'active') return false
    if (!Number.isSafeInteger(request.from) || !Number.isSafeInteger(request.to)) return false
    if (request.from <= 0 || request.to < request.from) return false
    const evidence = readWorkspaceEvidenceMeta(db, request)
    if (evidence === undefined) return false
    const management = managementDb(deps.env.MANAGEMENT_DB)
    const activeIds = new Set(
      (await listRegistryAgents(management, { kind: 'working', status: 'active' })).map(
        (row) => row.agentId,
      ),
    )
    const eligible = state.memberIds.filter(
      (agentId) => activeIds.has(agentId) && state.memberGenerations[agentId] !== undefined,
    )
    if (eligible.length === 0) return false
    const generations = new Map(
      eligible.map((agentId) => [agentId, state.memberGenerations[agentId]]),
    )
    const scope = request.scope
    const agentId = scope.startsWith('agent:') ? scope.slice('agent:'.length) : undefined
    if (scope.startsWith('workspace:') && scope !== `workspace:${state.workspaceId}`) return false
    if (scope.startsWith('shared:')) return false
    if (agentId !== undefined) {
      if (!eligible.includes(agentId)) return false
      if (!evidence.mentions.includes(agentId)) {
        if (evidence.mentions.length > 0 || evidence.everyone) return false
        const replyId = evidence.replyToMessageId
        if (replyId === null) return false
        const target = workspaceMessageById(db, replyId)
        if (target?.actorKind !== 'agent' || target.actorAgentId !== agentId) return false
      }
    } else if (!scope.startsWith('workspace:') && !scope.startsWith('shared:')) {
      return false
    }
    const needsAll = agentId === undefined
    const subjectIds = needsAll ? eligible : [agentId]
    const settings = await memberSettings(subjectIds)
    const afterActiveIds = new Set(
      (await listRegistryAgents(management, { kind: 'working', status: 'active' })).map(
        (row) => row.agentId,
      ),
    )
    const afterState = workspaceState(db)
    if (afterState === undefined || afterState.status !== 'active') return false
    const afterEligible = afterState.memberIds.filter(
      (id) => afterActiveIds.has(id) && afterState.memberGenerations[id] !== undefined,
    )
    if (afterEligible.length !== eligible.length) return false
    for (const id of eligible) {
      if (!afterEligible.includes(id) || afterState.memberGenerations[id] !== generations.get(id)) {
        return false
      }
    }
    for (const id of subjectIds) {
      const entry = settings.get(id)
      if (entry === undefined || !entry.extract) return false
      if (needsAll && !afterEligible.includes(id)) return false
    }
    return scope.startsWith('workspace:') || agentId !== undefined
  }

  async function memoryChangedFor(scopes: string[]): Promise<void> {
    const db = await deps.local
    const state = workspaceState(db)
    if (state === undefined) return
    const targets = new Set<string>()
    const sharedSpaces = new Set<string>()
    for (const scope of scopes) {
      if (scope.startsWith('agent:')) {
        const agentId = scope.slice('agent:'.length)
        if (state.memberIds.includes(agentId)) targets.add(agentId)
      } else if (scope.startsWith('shared:')) {
        sharedSpaces.add(scope.slice('shared:'.length))
      }
    }
    if (sharedSpaces.size > 0) {
      const subscribers = new Set(state.memberIds)
      const agents = await listRegistryAgents(managementDb(deps.env.MANAGEMENT_DB), {
        kind: 'working',
        status: 'active',
      })
      for (const agent of agents) subscribers.add(agent.agentId)
      const settings = await memberSettings([...subscribers])
      for (const agentId of subscribers) {
        const spaces = settings.get(agentId)?.sharedSpaces ?? []
        if ([...sharedSpaces].some((space) => spaces.includes(space))) targets.add(agentId)
      }
    }
    await Promise.allSettled(
      [...targets].map((agentId) => deps.env.AGENTS.getByName(agentId).memoryChanged()),
    )
  }

  return {
    readEntries,
    extractionContext,
    evidenceMeta,
    sourceQuote,
    curationAllowed,
    memoryChangedFor,
  }
}
