import { fn } from 'storybook/test'
import { history, savedAgents, scenario } from '../settings.js'
import { now } from '../workspace.js'
import { agentOf, answer, read, type Read } from './common.js'
import type {
  AgentPresetSummary,
  AgentSummary,
  AvatarChoice,
  ConfigWriteResult,
  RollbackConfigRequest,
} from '@kodama/agents/protocol'

const MOCK_PRESETS: AgentPresetSummary[] = [
  {
    id: 'agent-architect',
    version: 1,
    kind: 'working',
    displayName: 'たまご博士',
    defaultSlug: 'tamago',
    avatar: { color: 'yellow', plumage: 'capped', accessory: 'mortarboard' },
    tagline: '巣箱のドクター',
    summary: '新しい小鳥を一緒に生み出して、巣箱のみんなを毎朝見守るエージェント博士。',
    highlights: ['対話で新エージェント作成', '平日の履歴パトロール', '週次の定期実行チェック'],
    scheduleSummaries: [
      '平日 8:44 にみんなの会話を見回って、改善のヒントがあるときだけそっと提案',
      '毎週月曜 8:49 に定期実行のムダや残回数をチェック、直すものがあるときだけお知らせ',
    ],
  },
  {
    id: 'memory-agent',
    version: 1,
    kind: 'dedicated',
    displayName: 'メモ鳥',
    tagline: '記憶の番人',
    summary: 'すべての小鳥の会話から大切な事実・手順・スキルを自動で抽出して整理します。',
    highlights: ['会話から自動で記憶を抽出', '重複を整理してスキル化', 'ワークスペースに常駐'],
    scheduleSummaries: [],
  },
]

export const adminAgents = fn((): Read<AgentSummary[]> =>
  read('adminAgents', () => {
    const mainId = scenario.agents[0]?.agentId
    return scenario.agents.map(({ agentId }) => ({
      ...agentOf(agentId),
      main: agentId === mainId,
      ...(agentId === mainId ? { mainGeneration: 1 } : {}),
    }))
  }),
)

export const mainAgentState = fn(() =>
  read('mainAgentState', () => ({
    ...(scenario.agents[0] === undefined ? {} : { agentId: scenario.agents[0].agentId }),
    generation: 1,
    updatedAt: now.getTime(),
  })),
)

export const setMainAgent = fn(
  async (request: { agentId: string; expectedAgentId?: string; expectedGeneration: number }) => ({
    agentId: request.agentId,
    generation: request.expectedGeneration + 1,
    updatedAt: now.getTime(),
  }),
)

export const agentPresets = fn(() => read('agentPresets', () => MOCK_PRESETS))

export const agentConfig = fn((agentId: string) =>
  read('agentConfig', () => {
    const agent = agentOf(agentId)
    const removed = agent.status === 'deleting' || agent.status === 'deleted'
    const [config] = history
    return { agent, config: removed ? undefined : config, history: removed ? [] : history }
  }),
)

export const configHistoryPage = (request: { agentId: string; before: number }) =>
  read('configHistoryPage', () => history.filter((version) => version.version < request.before))

export const createAgent = fn(
  ({
    displayName,
    slug,
    avatar,
  }: {
    displayName: string
    slug?: string
    avatar?: AvatarChoice
  }): Promise<AgentSummary> => {
    const template = scenario.agents[0]
    if (!template) throw new Error('No mock agent template')
    const created: AgentSummary = {
      ...template,
      agentId: crypto.randomUUID(),
      displayName,
      ...(slug === undefined ? {} : { slug }),
      ...(avatar === undefined ? {} : { avatar }),
      status: 'active',
      desiredVersion: 1,
      appliedVersion: 1,
      pending: false,
      createdAt: now.getTime(),
      updatedAt: now.getTime(),
    }
    scenario.agents = [...scenario.agents, created]
    return answer(created)
  },
)

export const createAgentFromPreset = fn(
  ({
    presetId,
    displayName,
    slug,
  }: {
    presetId: string
    displayName?: string
    slug?: string
    timezone?: string
  }): Promise<AgentSummary> => {
    const preset = MOCK_PRESETS.find((item) => item.id === presetId) ?? MOCK_PRESETS[0]
    const template = scenario.agents[0]
    if (!template || !preset) throw new Error('No mock agent template')
    const created: AgentSummary = {
      ...template,
      agentId: crypto.randomUUID(),
      displayName: displayName ?? preset.displayName,
      slug: slug ?? preset.defaultSlug,
      status: 'active',
      desiredVersion: 1,
      appliedVersion: 1,
      pending: false,
      createdAt: now.getTime(),
      updatedAt: now.getTime(),
    }
    scenario.agents = [...scenario.agents, created]
    return answer(created)
  },
)

export const applyAgentPreset = fn(
  ({ agentId, presetId }: { agentId: string; presetId: string; timezone?: string }) => {
    const agent = agentOf(agentId)
    const nextVersion = agent.desiredVersion + 1
    const updated: AgentSummary = {
      ...agent,
      desiredVersion: nextVersion,
      appliedVersion: nextVersion,
      updatedAt: now.getTime(),
    }
    return answer({
      agent: updated,
      config: {
        version: nextVersion,
        apply: { state: 'applied' as const, appliedVersion: nextVersion },
      },
      skillsWritten: 3,
      schedulesSeeded: presetId ? 2 : 0,
    })
  },
)

export const renameAgent = fn(
  ({ agentId, ...changes }: { agentId: string; displayName?: string; slug?: string }) =>
    answer({ ...agentOf(agentId), ...changes }),
)

export const setAgentAvatar = fn(
  ({ agentId, avatar }: { agentId: string; avatar: AvatarChoice | null }) => {
    const { avatar: _, ...agent } = agentOf(agentId)
    const saved = { ...agent, ...(avatar && { avatar }), updatedAt: agent.updatedAt + 1 }
    savedAgents.set(agentId, saved)
    return answer(saved)
  },
)

export const moveAgent = fn(
  (request: { agentId: string; action: 'pause' | 'resume' | 'archive' | 'restore' | 'delete' }) => {
    const status = {
      pause: 'paused',
      resume: 'active',
      archive: 'archived',
      restore: 'active',
      delete: 'deleting',
    } as const
    return answer({
      ...agentOf(request.agentId),
      status: status[request.action],
      updatedAt: now.getTime(),
    })
  },
)

function stored({ expectedVersion }: { expectedVersion: number }): Promise<ConfigWriteResult> {
  const version = expectedVersion + 1
  return answer({ version, apply: { state: 'applied', appliedVersion: version } })
}

export const writeConfig = fn(
  (request: {
    agentId: string
    expectedVersion: number
    requestId: string
    settingsJson: string
    comment?: string
  }) => stored(request),
)

export const rollbackConfig = fn((request: RollbackConfigRequest & { agentId: string }) =>
  stored(request),
)
