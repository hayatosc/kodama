/**
 * How an approval request writes its state and its deadline.
 *
 * @module
 */

import { isRecord } from '#shared/lib/record.js'
import type { AgentPermissions, DeferredCallView } from '@kodama/agents/protocol'

export const PERMISSIONS = [
  { value: 'standard', label: '標準', detail: '全機能を許可し、重要な操作のみ確認します。' },
  { value: 'web', label: 'ウェブのみ', detail: '基本機能に加えて、ウェブ検索と閲覧を許可します。' },
  { value: 'ask', label: '毎回確認', detail: '基本機能を除き、各機能の実行前に確認します。' },
] as const satisfies readonly { value: AgentPermissions; label: string; detail: string }[]

export function proposedPermissions(argumentsJson: string): AgentPermissions {
  try {
    const input: unknown = JSON.parse(argumentsJson)
    if (isRecord(input))
      return PERMISSIONS.find(({ value }) => value === input.permissions)?.value ?? 'standard'
  } catch {
    // A malformed legacy request still needs to be dismissible.
  }
  return 'standard'
}

/** What became of a request that is no longer pending. */
export const APPROVAL_STATE_WORDS: Record<DeferredCallView['state'], string> = {
  pending: '承認待ち',
  approved: '承認しました',
  denied: '拒否しました',
  consumed: '承認して実行しました',
  expired: '期限が切れました',
}

/** The arguments a model passed, printed with two-space indents; the text as is if not JSON. */
export function formatArguments(argumentsJson: string): string {
  try {
    return JSON.stringify(JSON.parse(argumentsJson), null, 2)
  } catch {
    return argumentsJson
  }
}

/** A deadline as the request writes it, such as `11/26 09:28`, in the device's time zone. */
export function formatDeadline(at: number): string {
  const date = new Date(at)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
