import * as v from 'valibot'
import { AvatarChoiceSchema } from '#entities/agent/index.js'
import { isRecord } from '#shared/lib/record.js'
import type { AgentPermissions, AvatarChoice, DeferredCallView } from '@kodama/agents/protocol'

export const PERMISSIONS = [
  { value: 'standard', label: '標準', detail: '全機能を許可し、重要な操作のみ確認します。' },
  { value: 'web', label: 'ウェブのみ', detail: '基本機能に加えて、ウェブ検索と閲覧を許可します。' },
  { value: 'ask', label: '毎回確認', detail: '基本機能を除き、各機能の実行前に確認します。' },
] as const satisfies readonly { value: AgentPermissions; label: string; detail: string }[]

const CreationPreview = v.strictObject({
  displayName: v.pipe(v.string(), v.nonEmpty()),
  systemPrompt: v.optional(v.string()),
  avatar: v.optional(AvatarChoiceSchema),
  model: v.optional(v.strictObject({ provider: v.string(), modelId: v.string() })),
  permissions: v.optional(v.picklist(['standard', 'web', 'ask'])),
})

export function creationProposal(argumentsJson: string): {
  permissions: AgentPermissions
  preview?: v.InferOutput<typeof CreationPreview>
} {
  let input: unknown
  try {
    input = JSON.parse(argumentsJson)
  } catch {
    return { permissions: 'standard' }
  }
  const parsed = v.safeParse(CreationPreview, input)
  if (parsed.success)
    return { permissions: parsed.output.permissions ?? 'standard', preview: parsed.output }
  const proposed = isRecord(input) ? input.permissions : undefined
  return { permissions: PERMISSIONS.find(({ value }) => value === proposed)?.value ?? 'standard' }
}

export function contactMessage(call: DeferredCallView): string | undefined {
  if (call.toolName !== 'contact_agent') return undefined
  try {
    const input: unknown = JSON.parse(call.argumentsJson)
    return isRecord(input) && typeof input.message === 'string' ? input.message : undefined
  } catch {
    return undefined
  }
}

const ProposedAvatar = v.pipe(v.string(), v.parseJson(), v.object({ avatar: AvatarChoiceSchema }))

export function proposedAvatar(argumentsJson: string): AvatarChoice {
  const proposal = v.safeParse(ProposedAvatar, argumentsJson)
  return proposal.success ? proposal.output.avatar : {}
}

export const APPROVAL_STATE_WORDS: Record<DeferredCallView['state'], string> = {
  pending: '承認待ち',
  approved: '承認しました',
  denied: '拒否しました',
  consumed: '承認して実行しました',
  expired: '期限が切れました',
}

export function formatArguments(argumentsJson: string): string {
  try {
    return JSON.stringify(JSON.parse(argumentsJson), null, 2)
  } catch {
    return argumentsJson
  }
}

export function argumentFields(argumentsJson: string): { name: string; value: string }[] {
  let input: unknown
  try {
    input = JSON.parse(argumentsJson)
  } catch {
    return []
  }
  if (!isRecord(input)) return []
  return Object.entries(input).map(([name, value]) => ({
    name,
    value: argumentText(value),
  }))
}

function argumentText(value: unknown): string {
  if (typeof value === 'string') return value
  if (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === 'string' && item !== '' && !item.includes('\n'))
  )
    return value.join('\n')
  return JSON.stringify(value, null, 2)
}

export function bulkApprovable(calls: readonly DeferredCallView[]): DeferredCallView[] {
  const plain = calls.filter(
    (call) => call.state === 'pending' && !call.prompt && call.toolName !== 'create_agent',
  )
  return plain.length > 1 ? plain : []
}

export function formatDeadline(at: number): string {
  const date = new Date(at)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
