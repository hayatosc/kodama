import {
  agentIdentity,
  isListed,
  isReadable,
  runStateOf,
  type AgentPose,
} from '#entities/agent/index.js'
import type { SidebarAgent } from '#widgets/agent-sidebar/@x/app-shell.js'
import type { AgentSummary } from '@kodama/agents/protocol'

export function streamKeyOf(agents: readonly AgentSummary[]): string {
  return agents
    .filter((agent) => agent.kind === 'working' && isReadable(agent.status))
    .map((agent) => agent.agentId)
    .toSorted()
    .join(',')
}

export function selectedAgentOf(
  rows: readonly Pick<SidebarAgent, 'agentId'>[],
  chosen: string | undefined,
  main: string | undefined,
): string | undefined {
  return chosen !== undefined && rows.some((row) => row.agentId === chosen) ? chosen : main
}

const RESTING_LINE: Partial<Record<AgentSummary['status'], string>> = {
  provisioning: '準備中',
  pausing: '一時停止しています',
  paused: '一時停止中',
  archived: 'アーカイブ済み',
}

function restingPose(status: AgentSummary['status']): AgentPose {
  if (status === 'paused' || status === 'pausing') return 'paused'
  if (status === 'archived') return 'sleep'
  return 'idle'
}

export function sidebarRows(
  agents: readonly AgentSummary[],
  unread: Readonly<Record<string, number | null>>,
  mainAgentId: string | undefined,
): SidebarAgent[] {
  return agents.filter(isListed).map((agent) => ({
    agentId: agent.agentId,
    kind: agent.kind,
    displayName: agent.displayName,
    ...(agent.slug === undefined ? {} : { slug: agent.slug }),
    status: runStateOf(agent.status),
    avatar: {
      ...agentIdentity(
        agent.agentId,
        { kind: agent.kind, main: agent.agentId === mainAgentId },
        agent.avatar,
      ),
      pose: restingPose(agent.status),
    },
    latest: RESTING_LINE[agent.status] ?? '',
    latestAt: new Date(agent.updatedAt).toISOString(),
    unread: unread[agent.agentId] === null ? null : (unread[agent.agentId] ?? 0),
  }))
}
