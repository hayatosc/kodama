import { answerWithin } from '#shared/api/answer-within.js'
import { formatFailureReason } from '#shared/api/failure.js'
import { toastFailure } from '#shared/lib/toast-failure.js'
import { toast } from '#shared/ui/toast/index.js'
import {
  adminAgents,
  agentConfig,
  applyAgentPreset,
  createAgent,
  createAgentFromPreset,
  moveAgent,
  renameAgent,
  rollbackConfig,
} from '../api/agent-management.remote.js'
import { LIFECYCLE_WORDS, MOVE_WORDS, newestAgent, type LifecycleMove } from './agent.js'
import type { AgentSummary, ApplyAgentPresetResult, AvatarChoice } from '@kodama/agents/protocol'

const destination: Record<LifecycleMove, AgentSummary['status']> = {
  pause: 'paused',
  resume: 'active',
  archive: 'archived',
  restore: 'active',
  delete: 'deleting',
}

export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

export async function reportMove(
  agent: AgentSummary,
  action: LifecycleMove,
  changed: (id: string) => Promise<void>,
): Promise<void> {
  const { agentId, displayName } = agent
  const label = `${displayName} を${MOVE_WORDS[action]}`
  const registry = adminAgents()
  const detail = agentConfig(agentId)
  const observedRow = () =>
    newestAgent(
      registry.error ? undefined : registry.current?.find((item) => item.agentId === agentId),
      detail.error ? undefined : detail.current?.agent,
    )
  let receipt: AgentSummary
  try {
    receipt = await answerWithin(moveAgent({ agentId, action }))
  } catch (error) {
    await changed(agentId)
    const row = observedRow()
    let title: string
    if (!row) title = `${label}できたか分かりません`
    else if (action === 'delete' && row.status === 'deleting')
      title = `${displayName} は削除予定です。削除処理が完了したか分かりません`
    else if (action === 'delete' && row.status !== 'deleted') title = `${label}できませんでした`
    else title = `${label}の応答に失敗しました。現在の状態：${LIFECYCLE_WORDS[row.status]}`
    toast(title, { description: formatFailureReason(error), variant: 'destructive' })
    return
  }
  await changed(agentId)
  const row = observedRow()
  const observed = row && row.updatedAt > receipt.updatedAt ? row : receipt
  if (observed.status !== destination[action]) {
    toast(`${displayName} の現在の状態：${LIFECYCLE_WORDS[observed.status]}`)
    return
  }
  const title = action === 'delete' ? `${displayName} は削除予定です` : `${label}しました`
  toast(title, { variant: 'success' })
}

export async function reportCreate(input: {
  requestId: string
  displayName: string
  avatar?: AvatarChoice
}): Promise<AgentSummary | undefined> {
  try {
    const created = await answerWithin(createAgent(input))
    toast('エージェントを作成しました', { variant: 'success' })
    return created
  } catch (failure) {
    toastFailure(
      {
        refused: 'エージェントを作成できませんでした',
        unknown: 'エージェントを作成できたか分かりません',
      },
      failure,
    )
    return undefined
  }
}

export async function reportCreateFromPreset(input: {
  requestId: string
  presetId: string
  displayName?: string
  timezone?: string
}): Promise<AgentSummary | undefined> {
  try {
    const created = await answerWithin(
      createAgentFromPreset({
        ...input,
        timezone: input.timezone ?? browserTimezone(),
      }),
    )
    toast(`${created.displayName} を追加しました`, { variant: 'success' })
    return created
  } catch (failure) {
    toastFailure(
      {
        refused: 'プリセットからエージェントを追加できませんでした',
        unknown: 'プリセットからエージェントを追加できたか分かりません',
      },
      failure,
    )
    return undefined
  }
}

export async function reportApplyPreset(
  agentId: string,
  input: { requestId: string; presetId: string; timezone?: string },
  changed: (id: string) => Promise<void>,
): Promise<ApplyAgentPresetResult | undefined> {
  try {
    const result = await answerWithin(
      applyAgentPreset({
        agentId,
        ...input,
        timezone: input.timezone ?? browserTimezone(),
      }),
    )
    await changed(agentId)
    toast('プリセットを適用しました', { variant: 'success' })
    return result
  } catch (failure) {
    await changed(agentId)
    toastFailure(
      {
        refused: 'プリセットを適用できませんでした',
        unknown: 'プリセットを適用できたか分かりません',
      },
      failure,
    )
    return undefined
  }
}

export type AgentChange = {
  agentId: string
  version: number
  undo: { version: number } | { displayName: string }
}

export async function reportUndo(
  { agentId, version, undo }: AgentChange,
  changed: (id: string) => Promise<void>,
): Promise<void> {
  try {
    if ('displayName' in undo)
      await answerWithin(renameAgent({ agentId, displayName: undo.displayName }))
    else
      await answerWithin(
        rollbackConfig({
          requestId: crypto.randomUUID(),
          agentId,
          toVersion: undo.version,
          expectedVersion: version,
        }),
      )
  } catch (failure) {
    await changed(agentId)
    toastFailure(
      { refused: '変更を元に戻せませんでした', unknown: '変更を元に戻せたか分かりません' },
      failure,
    )
    return
  }
  await changed(agentId)
  toast('変更を元に戻しました', { variant: 'success' })
}

export async function reportRename(
  agentId: string,
  changes: { displayName: string },
  changed: (id: string) => Promise<void>,
): Promise<boolean> {
  try {
    await answerWithin(renameAgent({ agentId, ...changes }))
  } catch (failure) {
    await changed(agentId)
    toastFailure(
      { refused: '名前を変更できませんでした', unknown: '名前を変更できたか分かりません' },
      failure,
    )
    return false
  }
  await changed(agentId)
  toast('名前を変更しました', { variant: 'success' })
  return true
}
