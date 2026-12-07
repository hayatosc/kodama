/** Reconcile a lifecycle command with the registry even when a later object operation failed. @module */
import { reasonOf } from '#shared/lib/failure.js'
import { toast } from '#shared/ui/toast/index.js'
import { adminAgents, agentConfig, moveAgent } from '../api/settings.remote.js'
import { LIFECYCLE_WORDS, MOVE_WORDS, type LifecycleMove } from './admin.js'
import type { AgentSummary } from '@kodama/agents/protocol'

const destination: Record<LifecycleMove, AgentSummary['status']> = {
  pause: 'paused',
  resume: 'active',
  archive: 'archived',
  restore: 'active',
  delete: 'deleting',
}

/** Both lifecycle controls report the state read after the command, not an optimistic rollback. */
export async function reportMove(
  agent: AgentSummary,
  action: LifecycleMove,
  changed: (id: string) => Promise<void>,
): Promise<void> {
  const { agentId, displayName } = agent
  const label = `${displayName} を${MOVE_WORDS[action]}`
  const registry = adminAgents()
  const detail = agentConfig(agentId)
  let receipt: AgentSummary
  try {
    receipt = await moveAgent({ agentId, action })
  } catch (error) {
    await changed(agentId)
    const row =
      (!registry.error && registry.current?.find((item) => item.agentId === agentId)) ||
      (!detail.error && detail.current?.agent)
    let title: string
    if (!row) title = `${label}したか確認できませんでした`
    else if (action === 'delete' && row.status === 'deleting')
      title = `${displayName} は削除予定です。削除処理の完了を確認できませんでした`
    else if (action === 'delete' && row.status !== 'deleted') title = `${label}できませんでした`
    else title = `${label}の応答に失敗しました。現在の状態：${LIFECYCLE_WORDS[row.status]}`
    toast(title, { description: reasonOf(error), variant: 'destructive' })
    return
  }
  await changed(agentId)
  let observed = receipt
  for (const row of [
    !registry.error && registry.current?.find((item) => item.agentId === agentId),
    !detail.error && detail.current?.agent,
  ]) {
    if (row && row.updatedAt > observed.updatedAt) observed = row
  }
  if (observed.status !== destination[action]) {
    toast(`${displayName} の現在の状態：${LIFECYCLE_WORDS[observed.status]}`)
    return
  }
  const title = action === 'delete' ? `${displayName} は削除予定です` : `${label}しました`
  toast(title, { variant: 'success', duration: 4000 })
}
