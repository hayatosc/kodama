import { isRecord } from '#shared/lib/record.js'
import { resultObject, toolResultOf } from './entries.js'
import type { EntryRecord, ApprovalDecision } from './entries.js'
import type { AgentLive } from './transcript.js'
import type { DeferredCallView } from '@kodama/agents/protocol'

export function transcriptItems(live: AgentLive): AgentLive['items'] {
  const delivered = new Set(live.delivered)
  const replies = new Set<string>()
  const output: AgentLive['items'] = []
  let running = live.running
  for (const item of live.items.toReversed()) {
    if (item.kind === 'assistant') replies.add(item.text.trim())
    if (
      item.kind === 'scheduled' ||
      item.kind === 'event' ||
      item.kind === 'user' ||
      item.kind === 'peer'
    ) {
      replies.clear()
      running = false
    }
    if (item.kind !== 'tool' || item.name !== 'send_outbox') {
      output.push(item)
      continue
    }
    const receipt = live.tools[item.key]
    const result = receipt?.state === 'done' ? resultObject(receipt.result) : undefined
    if (
      result?.deliveryState !== 'dispatched' &&
      !(
        result?.deliveryState === 'pending' &&
        typeof result.seq === 'number' &&
        delivered.has(result.seq)
      )
    ) {
      output.push(item)
      continue
    }
    const { summary, details } = item.args
    if (typeof summary !== 'string' || !summary.trim()) {
      output.push(item)
      continue
    }
    const text =
      typeof details === 'string' && details.trim() && details !== summary
        ? `${summary}\n\n${details}`
        : summary
    if (replies.has(text.trim())) continue
    output.push(running ? item : { kind: 'assistant', entryId: item.entryId, key: item.key, text })
  }
  return output.reverse()
}

export function approvalSlots(
  live: AgentLive,
  approvals: readonly DeferredCallView[],
  decisions: readonly ApprovalDecision[],
) {
  const states = new Map<string, ApprovalDecision['state']>()
  for (const item of live.items) {
    if (item.kind === 'event')
      for (const decision of item.decisions ?? []) states.set(decision.approvalId, decision.state)
  }
  for (const decision of decisions) states.set(decision.approvalId, decision.state)
  const pending = new Map(
    approvals
      .filter((call) => call.state === 'pending' && !states.has(call.approvalId))
      .map((call) => [call.approvalId, call]),
  )
  const slots = new Map<string, DeferredCallView | string>()
  const reports = new Map<string, string>()
  const results = new Map<string, { key: string; message: string }>()
  const hidden = new Set<string>()
  for (const item of live.items) {
    if (item.kind !== 'tool' || item.name !== 'update_agent_config') continue
    const progress = live.tools[item.key]
    if (progress?.state !== 'done') continue
    const receipt = resultObject(progress.result)
    if (typeof receipt?.approvalId !== 'string' || !Array.isArray(receipt.selected)) continue
    const count = receipt.selected.length
    const message =
      receipt.status === 'applied'
        ? `${count}件を反映しました`
        : receipt.status === 'saved'
          ? `${count}件を保存しました。反映待ちです`
          : '反映を確認できませんでした'
    slots.set(item.key, message)
    results.set(receipt.approvalId, { key: item.key, message })
  }
  for (const item of live.items) {
    if (item.kind !== 'tool') continue
    const text = live.tools[item.key]?.result
    if (!text?.includes('"approvalId"')) continue
    const result = resultObject(text)
    if (
      result?.status !== 'deferred' ||
      result.toolName !== item.name ||
      typeof result.approvalId !== 'string'
    )
      continue
    const id = result.approvalId
    const call = pending.get(id)
    if (result.choiceKind === 'instructions' || result.choiceKind === 'question') {
      if (typeof result.question === 'string') reports.set(item.key, result.question)
      const receipt = results.get(id)
      const state = states.get(id)
      if (receipt || state) {
        slots.set(
          item.key,
          receipt?.message ??
            (state === 'denied'
              ? '今回は見送りました'
              : state === 'expired'
                ? '期限切れ'
                : result.choiceKind === 'question'
                  ? '回答しました'
                  : '選択した内容を承認しました'),
        )
        if (receipt) hidden.add(receipt.key)
        pending.delete(id)
        continue
      }
    }
    if (call?.toolName === item.name) {
      slots.set(item.key, call)
      pending.delete(id)
    } else {
      const state = states.get(id)
      if (state)
        slots.set(
          item.key,
          state === 'denied' ? '拒否しました' : state === 'expired' ? '期限切れ' : '承認しました',
        )
    }
  }
  return { slots, reports, hidden, remaining: [...pending.values()] }
}

export function toolResultText(name: string, text: string): string {
  const contact = name === 'contact_agent' || name === 'contact_result' || name === 'contact_status'
  if (!contact && name !== 'remember' && name !== 'create_agent' && !text.includes('"approvalId"'))
    return text
  const result = resultObject(text)
  if (!result) return text
  if (
    result.status === 'deferred' &&
    result.toolName === name &&
    typeof result.approvalId === 'string'
  )
    return '承認を依頼しました'
  if (contact) {
    if (result.status === 'answered' && result.expired !== true) {
      const reply = isRecord(result.result) ? result.result : undefined
      const answer = reply?.text ?? result.answer
      if (typeof answer === 'string' && answer.length > 0)
        return reply?.truncated === true || result.truncated === true
          ? `${answer}\n\n（返信の一部を省略しました）`
          : answer
    }
    return contactStatusText(result) ?? text
  }
  if (name === 'remember' && result.status === 'accepted' && typeof result.jobId === 'string')
    return '記憶の保存依頼を受け付けました'
  if (
    name === 'create_agent' &&
    result.status === 'active' &&
    typeof result.displayName === 'string'
  )
    return `「${result.displayName}」を作成しました`
  return text
}

export function contactRecipient(text: string): string | undefined {
  const id = resultObject(text)?.agentId
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

export function answeringRecipient(entry: EntryRecord): string | undefined {
  const result = toolResultOf(entry)
  if (!result || result.error) return undefined
  const receipt = resultObject(result.result)
  if (receipt?.status !== 'answered' || receipt.expired === true) return undefined
  return typeof receipt.agentId === 'string' && receipt.agentId.length > 0
    ? receipt.agentId
    : undefined
}

export function contactOutcome(text: string): string | undefined {
  const receipt = resultObject(text)
  return receipt && contactStatusText(receipt)
}

function contactStatusText(receipt: Record<string, unknown>): string | undefined {
  if (receipt.expired === true) return '期限切れ'
  switch (receipt.status) {
    case 'deferred':
      return '承認待ち'
    case 'approval_requested':
      return '依頼先のチャットで承認を確認してください'
    case 'answered':
      return '返信あり'
    case 'pending':
      return '返信待ち'
    case 'unanswered':
      return '返信なし'
    case 'cancelled':
      return '取り消し'
    case 'expired':
      return '期限切れ'
    case 'not_found':
      return '依頼が見つかりません'
    case 'failed':
      return '連絡失敗'
    default:
      return undefined
  }
}
