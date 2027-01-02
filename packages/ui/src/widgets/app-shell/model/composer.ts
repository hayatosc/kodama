import type { AgentSummary } from '@kodama/agents/protocol'

export function sendRefusal(
  agent: Pick<AgentSummary, 'kind' | 'status'> | undefined,
): string | undefined {
  if (!agent) return undefined
  if (agent.kind === 'dedicated') return 'このエージェントにはメッセージを送信できません'
  switch (agent.status) {
    case 'active':
      return undefined
    case 'provisioning':
      return '準備中のため送信できません'
    case 'pausing':
    case 'paused':
      return '一時停止中のため送信できません'
    case 'archived':
      return 'アーカイブ済みのため送信できません'
    default:
      return '削除済みのため送信できません'
  }
}
