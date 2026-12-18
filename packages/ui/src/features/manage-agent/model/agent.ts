import type { AgentStatus, AgentSummary } from '@kodama/agents/protocol'

export const HISTORY_PAGE = 50

export function newestAgent(...rows: (AgentSummary | undefined)[]): AgentSummary | undefined {
  let newest: AgentSummary | undefined
  for (const row of rows) {
    if (!row) continue
    if (
      !newest ||
      row.updatedAt > newest.updatedAt ||
      (row.updatedAt === newest.updatedAt &&
        row.desiredVersion === newest.desiredVersion &&
        row.appliedVersion > newest.appliedVersion)
    )
      newest = row
  }
  return newest
}

export const LIFECYCLE_WORDS: Record<AgentStatus, string> = {
  provisioning: '準備中',
  active: '稼働中',
  pausing: '停止処理中',
  paused: '一時停止',
  archived: 'アーカイブ',
  deleting: '削除待ち',
  deleted: '削除済み',
}

export type LifecycleMove = 'pause' | 'resume' | 'archive' | 'restore' | 'delete'

export const MOVE_WORDS: Record<LifecycleMove, string> = {
  pause: '一時停止',
  resume: '再開',
  archive: 'アーカイブ',
  restore: '復元',
  delete: '削除',
}

type LifecycleRow = Pick<AgentSummary, 'agentId' | 'kind' | 'status'>

function stateMoves(agent: LifecycleRow): LifecycleMove[] {
  if (agent.kind !== 'working') return []
  switch (agent.status) {
    case 'active':
      return ['pause', 'archive', 'delete']
    case 'pausing':
      return ['resume']
    case 'paused':
      return ['resume', 'archive', 'delete']
    case 'archived':
      return ['restore', 'delete']
    case 'provisioning':
      return ['delete']
    case 'deleting':
    case 'deleted':
      return []
  }
}

export function movesOf(
  agent: LifecycleRow,
  agents: readonly LifecycleRow[] | undefined,
): LifecycleMove[] {
  const moves = stateMoves(agent)
  const another = agents?.some(
    (other) =>
      other.kind === 'working' &&
      other.agentId !== agent.agentId &&
      other.status !== 'deleting' &&
      other.status !== 'deleted',
  )
  return another ? moves : moves.filter((move) => move !== 'delete')
}

export const MOVE_CONFIRMATION = {
  pause:
    '実行中の処理を止め、待機中の入力を取り下げます。再開しても、取り下げた入力は元に戻りません。',
  archive:
    '実行中の処理を止め、待機中の入力を取り下げます。履歴・記憶・設定は残りますが、エージェントを復元しても、取り下げた入力は元に戻りません。',
  delete: '実行中の処理をすべて止め、7日後に設定・記憶・履歴・ファイルを削除します。',
}

export function confirms(move: LifecycleMove): move is keyof typeof MOVE_CONFIRMATION {
  return move in MOVE_CONFIRMATION
}
