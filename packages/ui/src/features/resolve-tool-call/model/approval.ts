import * as v from 'valibot'
import { ACTIVITY_STATUS_WORDS } from '#entities/activity/index.js'
import { avatarFrom, AvatarChoiceSchema } from '#entities/agent/index.js'
import { formatDayTime } from '#shared/lib/dates.js'
import { formatToolDisplayName, isBuiltinTool, type McpToolDisplayMap } from '#shared/lib/mcp.js'
import { isRecord } from '#shared/lib/record.js'
import { formatRule } from '#shared/lib/schedule.js'
import type {
  AgentPermissions,
  AvatarChoice,
  ChoicePrompt,
  DeferredCallView,
  ResolveDeferredCallRequest,
} from '@kodama/agents/protocol'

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
  reservations: v.optional(
    v.array(
      v.strictObject({
        schedule: v.unknown(),
        instruction: v.string(),
        sessionMode: v.optional(v.picklist(['new', 'resume'])),
      }),
    ),
  ),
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

const REFERENCES = new Set([
  'agentId',
  'artifactId',
  'contact_id',
  'proposalId',
  'selectedWorkspaceId',
  'serverId',
  'target',
  'taskId',
  'task_id',
])
const INTERNAL = new Set([
  'before',
  'cursor',
  'expectedRevision',
  'expectedVersion',
  'handoffKey',
  'offset',
  'page',
  'revision',
])

const FIELD_LABELS: Record<string, string> = {
  action: '操作',
  artifactIds: '添付するファイル',
  asked: '頼まれた言葉',
  body: '内容',
  code: 'コード',
  choices: '選択肢',
  content: '内容',
  count: '日数を数える期間',
  dates: '調べる日付',
  dependencies: '使用するパッケージ',
  description: '説明',
  details: '詳細',
  displayName: '新しい名前',
  endpoint: '接続先',
  evidence: '根拠',
  extraTools: '追加で使えるツール',
  filename: 'ファイル名',
  files: '使うファイル',
  filter: '状態',
  input: '入力',
  instruction: '依頼内容',
  label: 'ラベル',
  labels: 'ラベル',
  limit: '読み取る件数',
  max_chars: '読み取る文字数の上限',
  mediaType: 'ファイルの種類',
  message: '依頼内容',
  mode: '読み方',
  model: 'モデル',
  name: '名前',
  newWorkspaceInstructions: '新しいワークスペースの指示文',
  newWorkspaceMembers: '新しいワークスペースのメンバー',
  newWorkspaceName: '新しいワークスペースの名前',
  operation: '操作',
  permissions: '権限',
  pickOne: '選び方',
  query: '検索する言葉',
  more_queries: '同時に検索する言葉',
  reason: '理由',
  requestText: '依頼内容',
  reservations: '予約',
  schedule: '日時',
  sessionMode: '会話',
  session_mode: '会話',
  slug: '作業の識別名',
  status: '状態',
  summary: '要約',
  systemPrompt: '指示文',
  timezone: 'タイムゾーン',
  title: 'タイトル',
  toolIds: '使うツール',
  toolPolicy: 'ツールごとの確認',
  tools: '使えるツール',
  urgency: '急ぎ度',
  url: 'URL',
  more_urls: '同時に開く URL',
  virtualModules: '追加のコード',
  waiting: '新着か返信中のものだけ',
  workspaceIds: 'ワークスペース',
}

/** Names that mean the same in every service. Others are shown as the service calls them. */
const EXTERNAL_LABELS: Record<string, string> = {
  to: '宛先',
  cc: 'CC',
  bcc: 'BCC',
  query: '検索する言葉',
  recipients: '宛先',
  subject: '件名',
  title: 'タイトル',
  body: '本文',
  message: 'メッセージ',
  description: '説明',
  comment: 'コメント',
  url: 'URL',
  filename: 'ファイル名',
  fileName: 'ファイル名',
  attendees: '参加者',
  email: 'メールアドレス',
  location: '場所',
  dateTime: '日時',
  start: '開始',
  startTime: '開始',
  start_time: '開始',
  end: '終了',
  endTime: '終了',
  end_time: '終了',
  timeZone: 'タイムゾーン',
  timezone: 'タイムゾーン',
}

export const CONVERSATION_WORDS = { new: '毎回新しい会話で実行', resume: '前回の会話を続けて実行' }
const OPERATION_WORDS = {
  create: '追加',
  pause: '一時停止',
  resume: '再開',
  edit: '変更',
  cancel: '取り消し',
  register: '登録',
  connect: '接続',
  discover: 'ツールの確認',
  assign: '割り当て',
  status: '状況の確認',
}
const VALUE_WORDS: Record<string, Record<string, string>> = {
  action: OPERATION_WORDS,
  filter: {
    active: '予約済み',
    paused: '停止中',
    completed: '実行済み',
    cancelled: '取り消し済み',
    failed: '実行に失敗しました',
  },
  operation: OPERATION_WORDS,
  sessionMode: CONVERSATION_WORDS,
  session_mode: CONVERSATION_WORDS,
  mode: { recent: '最近の会話', search: '検索' },
  status: ACTIVITY_STATUS_WORDS,
  urgency: { normal: '通常', immediate: 'すぐに通知' },
}
const POLICY_WORDS: Record<string, string> = {
  allow: '確認なしで実行',
  auto: '重要な操作のみ確認',
  ask: '毎回確認',
  deny: '使わない',
}

const ChoiceList = v.array(v.object({ label: v.string(), detail: v.string() }))
const Period = v.object({ from: v.optional(v.string()), to: v.string() })

const Bounds = { start_at: v.optional(v.string()), end_at: v.optional(v.string()) }
const ProposedSchedule = v.variant('kind', [
  v.strictObject({
    kind: v.literal('once'),
    run_at: v.optional(v.string()),
    delay_seconds: v.optional(v.number()),
  }),
  v.strictObject({ kind: v.literal('interval'), every_seconds: v.number(), ...Bounds }),
  v.strictObject({
    kind: v.literal('cron'),
    expression: v.string(),
    timezone: v.string(),
    days_off: v.optional(v.picklist(['skip_holidays', 'previous_workday', 'next_workday'])),
    ...Bounds,
  }),
])

export function scheduleText(value: unknown): string | undefined {
  const parsed = v.safeParse(ProposedSchedule, value)
  if (!parsed.success) return undefined
  const plan = parsed.output
  if (plan.kind === 'once') {
    if (plan.run_at !== undefined) {
      const start = Date.parse(plan.run_at)
      return Number.isNaN(start) ? undefined : formatRule({ kind: 'once', start })
    }
    if (plan.delay_seconds === undefined) return undefined
    const interval = formatRule({ kind: 'interval', start: 0, every: plan.delay_seconds * 1000 })
    return `${interval.replace(/ごと$/u, '後')}に1回`
  }
  const rule =
    plan.kind === 'interval'
      ? formatRule({ kind: 'interval', start: 0, every: plan.every_seconds * 1000 })
      : formatRule({
          kind: 'cron',
          start: 0,
          expression: plan.expression,
          timezone: plan.timezone,
          ...(plan.days_off && { daysOff: plan.days_off }),
        })
  const bounds = [
    plan.start_at && `開始 ${formatMoment(plan.start_at)}`,
    plan.end_at && `終了 ${formatMoment(plan.end_at)}`,
  ].filter(Boolean)
  return [rule, ...bounds].join('\n')
}

function formatMoment(value: string): string {
  const at = new Date(value)
  return Number.isNaN(at.getTime()) ? value : formatDayTime(at)
}

function distinctToolName(name: string, mcpTools?: McpToolDisplayMap): string {
  const label = formatToolDisplayName(name, mcpTools)
  if (label === name || isBuiltinTool(name)) return label
  const unique =
    mcpTools?.[name] !== undefined &&
    Object.keys(mcpTools).every(
      (other) => other === name || formatToolDisplayName(other, mcpTools) !== label,
    )
  return unique ? label : `${label}（${name}）`
}

function builtinText(name: string, value: unknown, mcpTools?: McpToolDisplayMap): string {
  if (name === 'schedule') return scheduleText(value) ?? argumentText(value)
  if (
    (name === 'tools' || name === 'extraTools') &&
    Array.isArray(value) &&
    value.every((item) => typeof item === 'string')
  )
    return value.map((item) => distinctToolName(item, mcpTools)).join('\n')
  if (name === 'toolPolicy' && isRecord(value))
    return Object.entries(value)
      .map(
        ([tool, policy]) =>
          `${distinctToolName(tool, mcpTools)}: ${POLICY_WORDS[String(policy)] ?? String(policy)}`,
      )
      .join('\n')
  if ((name === 'artifactIds' || name === 'files' || name === 'toolIds') && Array.isArray(value))
    return `${value.length}件`
  if (name === 'model' && isRecord(value) && typeof value.modelId === 'string') return value.modelId
  if (name === 'permissions')
    return PERMISSIONS.find((choice) => choice.value === value)?.label ?? argumentText(value)
  if (name === 'reservations' && Array.isArray(value) && value.every(isRecord))
    return value
      .map((item) =>
        `${scheduleText(item.schedule) ?? ''}\n${argumentText(item.instruction)}`.trim(),
      )
      .join('\n\n')
  if (name === 'pickOne') return value === true ? 'どれか1つ' : 'いくつでも'
  if (typeof value === 'boolean') return value ? 'はい' : 'いいえ'
  const choices = name === 'choices' ? v.safeParse(ChoiceList, value) : undefined
  if (choices?.success)
    return choices.output.map(({ label, detail }) => `${label}: ${detail}`).join('\n')
  const period = name === 'count' ? v.safeParse(Period, value) : undefined
  if (period?.success) return `${period.output.from ?? '今日'}〜${period.output.to}`
  const word = typeof value === 'string' ? VALUE_WORDS[name]?.[value] : undefined
  return word ?? argumentText(value)
}

export interface ToolField {
  name: string
  value: string
  code?: boolean
  whole?: boolean
}

/** What a tool was given, in the words of the owner. */
export function toolFields(
  toolName: string,
  input: Record<string, unknown>,
  mcpTools?: McpToolDisplayMap,
): ToolField[] {
  const entries = Object.entries(input)
  if (!isBuiltinTool(toolName))
    return entries.map(([name, value]) => ({
      name: externalLabel(name, input),
      value: argumentText(value),
    }))
  return entries
    .filter(([name]) => !REFERENCES.has(name) && !INTERNAL.has(name))
    .map(([name, value]) => ({
      name: FIELD_LABELS[name] ?? name,
      value: builtinText(name, value, mcpTools),
      ...(name === 'code' && { code: true }),
      ...(name === 'systemPrompt' && { whole: true }),
    }))
}

export function approvalFields(
  call: Pick<DeferredCallView, 'toolName' | 'argumentsJson' | 'reason'>,
  mcpTools?: McpToolDisplayMap,
): { fields: ToolField[]; refers: boolean } {
  let input: unknown
  try {
    input = JSON.parse(call.argumentsJson)
  } catch {
    return { fields: [], refers: false }
  }
  if (!isRecord(input)) return { fields: [], refers: false }
  const names = Object.keys(input)
  const explained =
    typeof input.reason === 'string' &&
    isBuiltinTool(call.toolName) &&
    call.reason.includes(input.reason)
  const shown = explained
    ? Object.fromEntries(Object.entries(input).filter(([name]) => name !== 'reason'))
    : input
  return {
    fields: toolFields(call.toolName, shown, mcpTools),
    refers:
      isBuiltinTool(call.toolName) &&
      names.some((name) => REFERENCES.has(name) || INTERNAL.has(name)),
  }
}

export function reasonParts({ toolName, reason }: Pick<DeferredCallView, 'toolName' | 'reason'>): {
  statement: string
  changes: { label: string; text: string }[]
} {
  if (toolName !== 'update_agent_config') return { statement: reason, changes: [] }
  const [statement = '', ...lines] = reason.split('\n')
  const changes = lines.flatMap((line) => {
    const [, label, text] = /^(追加|削除)：(.+)$/u.exec(line) ?? []
    return label && text ? [{ label, text }] : []
  })
  return changes.length === lines.length
    ? { statement, changes }
    : { statement: reason, changes: [] }
}

/** Two names of one request never get the same word. */
function externalLabel(name: string, siblings: Record<string, unknown>): string {
  const label = Object.hasOwn(EXTERNAL_LABELS, name) ? EXTERNAL_LABELS[name] : undefined
  const shared = Object.keys(siblings).some(
    (other) => other !== name && (other === label || EXTERNAL_LABELS[other] === label),
  )
  return label && !shared ? label : name
}

const ZONED_MOMENT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|([+-])(\d{2}):(\d{2}))$/

/** The clock of the time zone in the text, which is named when the reader lives in another one. */
function writtenMoment(value: string): string {
  const at = new Date(value)
  const [, sign, hours, minutes] = ZONED_MOMENT.exec(value) ?? []
  if (Number.isNaN(at.getTime())) return value
  const local = -at.getTimezoneOffset()
  const offset = sign ? Number(`${sign}1`) * (Number(hours) * 60 + Number(minutes)) : local
  const clock = new Date(at.getTime() + offset * 60_000).toISOString()
  const [year, month, day] = clock.slice(0, 10).split('-').map(Number)
  const weekday = '日月火水木金土'[new Date(clock).getUTCDay()]
  const zone = offset === local ? '' : `（UTC${sign}${hours}:${minutes}）`
  return `${year}/${month}/${day}(${weekday}) ${clock.slice(11, 16)}${zone}`
}

function scalarText(value: unknown): string | undefined {
  if (value === null) return '（なし）'
  if (typeof value === 'boolean') return value ? 'はい' : 'いいえ'
  if (typeof value === 'number') return String(value)
  if (typeof value !== 'string') return undefined
  return ZONED_MOMENT.test(value) ? writtenMoment(value) : value
}

/** Lines of names and values, or nothing when a text could pass for a line of its own. */
function nestedLines(value: unknown): string[] | undefined {
  const text = scalarText(value)
  if (text !== undefined) return text.includes('\n') ? undefined : [text || '（空）']
  if (Array.isArray(value)) {
    const items = value.map(nestedLines)
    if (items.length === 0) return ['（なし）']
    if (!items.every((lines) => lines !== undefined)) return undefined
    if (items.every((lines) => lines.length === 1)) return items.flat()
    return items.flatMap((lines) => lines.map((line, i) => `${i === 0 ? '・' : '　'}${line}`))
  }
  if (!isRecord(value)) return undefined
  const lines: string[] = []
  for (const [name, inner] of Object.entries(value)) {
    const shown = nestedLines(inner)
    if (!shown || name.includes('\n')) return undefined
    const label = externalLabel(name, value)
    if (shown.length === 1) lines.push(`${label}: ${shown[0]}`)
    else lines.push(`${label}:`, ...shown.map((line) => `　${line}`))
  }
  return lines.length > 0 ? lines : ['（なし）']
}

function argumentText(value: unknown): string {
  return scalarText(value) ?? nestedLines(value)?.join('\n') ?? JSON.stringify(value, null, 2)
}

export function isSingleInstruction(prompt: ChoicePrompt | undefined): boolean {
  return prompt?.kind === 'instructions' && prompt.choices.length === 1
}

/** What the owner changed on the card of a new agent, instead of what was proposed. */
export interface CreationChoice {
  permissions?: AgentPermissions
  avatar?: AvatarChoice
}

export function creationOptions(
  { approvalId, argumentsJson }: Pick<DeferredCallView, 'approvalId' | 'argumentsJson'>,
  chosen: CreationChoice = {},
) {
  return {
    agentPermissions: chosen.permissions ?? creationProposal(argumentsJson).permissions,
    agentAvatar: {
      ...avatarFrom(approvalId),
      ...proposedAvatar(argumentsJson),
      ...chosen.avatar,
    },
  }
}

export function bulkDecision(
  call: DeferredCallView,
  decision: ResolveDeferredCallRequest['decision'],
  chosen?: CreationChoice,
): ResolveDeferredCallRequest {
  const { approvalId, prompt, toolName } = call
  return {
    approvalId,
    decision,
    ...(decision === 'approve' && isSingleInstruction(prompt) && { selected: [0] }),
    ...(decision === 'approve' && toolName === 'create_agent' && creationOptions(call, chosen)),
  }
}

export function bulkApprovable(calls: readonly DeferredCallView[]): DeferredCallView[] {
  const plain = calls.filter(
    (call) =>
      call.state === 'pending' &&
      (!call.prompt || isSingleInstruction(call.prompt)) &&
      call.toolName !== 'delete_agent',
  )
  return plain.length > 1 ? plain : []
}
