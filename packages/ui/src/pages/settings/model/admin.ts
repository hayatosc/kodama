import { validate } from 'uuid'
import { ACCESSORY_WORDS, COLOR_WORDS, PLUMAGE_WORDS } from '#entities/agent/model/avatar.js'
import { HISTORY_PAGE } from '#features/manage-agent/model/agent.js'
import { formatFailureReason } from '#shared/api/failure.js'
import type {
  AgentSettings,
  AgentSummary,
  ConfigVersion,
  AuditQuery,
  ConsistencyCheck,
  ConsistencyFacts,
  ConsistencyFinding,
  CredentialMetadata,
  UsageGroup,
  UsageQuery,
  UsageReport,
  UsageTotal,
  UsageTotals,
} from '@kodama/agents/protocol'

const AUTOMATIC_NOTES: Record<string, string> = {
  'UI: model and tools': 'モデル・機能の設定を変更',
  'Remove inherited MCP read confirmations': 'アプリの更新に合わせて調整',
  'Enable workspace discovery read tools and remove inherited MCP read confirmations':
    'アプリの更新に合わせて調整',
}

export function versionNote({ version, comment, settings, source }: ConfigVersion): string {
  if (!comment) return ''
  if (version === 1 && comment === 'create') return 'エージェントを作成'
  if (version === 1 && source === 'system' && comment === 'seed') return '初期設定'
  const rollback = /^rollback to version (\d+)$/u.exec(comment)
  if (rollback) return `バージョン ${rollback[1]} の内容を復元`
  const preset = settings.preset
  if (preset && comment === `Apply preset ${preset.id}@v${preset.version}`)
    return `プリセットのバージョン ${preset.version} を適用`
  return AUTOMATIC_NOTES[comment] ?? comment
}

const settingLabels: readonly [keyof AgentSettings, string][] = [
  ['model', 'モデル'],
  ['systemPrompt', 'エージェントへの指示'],
  ['thinkingLevel', '思考レベル'],
  ['tools', '使える機能'],
  ['toolPolicy', '実行時の確認'],
  ['webSearchRoute', 'ウェブ検索'],
  ['mcp', '外部連携'],
  ['disabledMcpServerIds', '外部連携'],
  ['sharedSpaces', '共有スペース'],
  ['memoryPolicy', '記憶'],
  ['preset', 'プリセット'],
  ['description', '説明'],
  ['labels', 'ラベル'],
  ['schemaVersion', '設定の形式'],
]

function orderedSettings(value: unknown): string | undefined {
  return JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  )
}

export function changedSettings(current: AgentSettings, target: AgentSettings): string[] {
  const changed = new Set<string>()
  for (const [field, label] of settingLabels) {
    if (orderedSettings(current[field]) !== orderedSettings(target[field])) changed.add(label)
  }
  return [...changed]
}

const pad = (value: number) => String(value).padStart(2, '0')

export function formatTime(at: number | null | undefined): string {
  if (at === null || at === undefined) return '—'
  const time = new Date(at)
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`
}

const usd = (digits: number, roundingMode: 'halfExpand' | 'floor') =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    roundingMode,
  })
const cent = usd(2, 'halfExpand')
const subCentAmount = usd(4, 'halfExpand')
const centLowerBound = usd(2, 'floor')
const subCentLowerBound = usd(4, 'floor')

export function formatUsd(amount: number, lowerBound = false): string {
  const subCent = amount < 0.01 && amount > 0
  if (lowerBound) return (subCent ? subCentLowerBound : centLowerBound).format(amount)
  return (subCent ? subCentAmount : cent).format(amount)
}

export function usageAmount(
  group: Pick<UsageGroup, 'unknown' | 'reported' | 'partial'>,
  pick: (totals: UsageTotals) => number,
  format: (value: number, lowerBound: boolean) => string,
): string {
  return measuredAmount(
    {
      unknown: group.unknown,
      reported: group.reported.attempts,
      partial: group.partial.attempts,
    },
    pick(group.reported) + pick(group.partial),
    format,
  )
}

export function measuredAmount(
  attempts: Pick<UsageTotal, 'unknown' | 'reported' | 'partial'>,
  amount: number,
  format: (value: number, lowerBound: boolean) => string,
): string {
  if (attempts.reported + attempts.partial === 0 && attempts.unknown > 0) return '不明'
  const lowerBound = attempts.partial > 0 || attempts.unknown > 0
  const value = format(amount, lowerBound)
  return lowerBound ? `${value} 以上` : value
}

export function olderHistoryBefore(page: readonly { version: number }[]): number | undefined {
  if (page.length < HISTORY_PAGE) return undefined
  const oldest = Math.min(...page.map((version) => version.version))
  return oldest > 1 ? oldest : undefined
}

export function olderHistoryCursors(
  first: readonly { version: number }[],
  read: (before: number) => readonly { version: number }[] | undefined,
  count: number,
): number[] {
  const cursors: number[] = []
  let page: readonly { version: number }[] | undefined = first
  while (cursors.length < count && page !== undefined) {
    const before = olderHistoryBefore(page)
    if (before === undefined) break
    cursors.push(before)
    page = read(before)
  }
  return cursors
}

export const CREDENTIAL_STATUS_WORDS: Record<CredentialMetadata['status'], string> = {
  active: '有効',
  revoked: '失効',
  needs_reauth: '再ログインが必要',
}

export function reauthCommand(credential: Pick<CredentialMetadata, 'provider'>): string {
  return `pnpm agent credentials login --provider ${credential.provider}`
}

export const CALLBACK_PREFIX = 'http://127.0.0.1:1455/auth/callback?'

export function isCallbackAddress(input: string): boolean {
  return input.trim().startsWith(CALLBACK_PREFIX)
}

const LOGIN_FAILURE_WORDS: Record<string, string> = {
  expired: 'ログインの有効期限が切れました。最初からやり直してください',
  invalid_login: 'このログインは続行できません。最初からやり直してください',
  invalid_domain: 'Enterprise ドメインの形式が正しくありません。例：company.ghe.com',
  invalid_url: 'URL 全体を貼り付けてください',
  wrong_redirect: `${CALLBACK_PREFIX.slice(0, -1)} の URL ではありません`,
  authorization_rejected: '{service} へのサインインが拒否されました',
  missing_code: 'URL に code が含まれていません',
  state_mismatch: '別のログインの URL です。このログインで開いたページの URL を貼り付けてください',
  missing_client_id: 'URL に client_id が含まれていません',
  missing_scope: 'サブスクリプションの利用が許可されませんでした。最初からログインし直してください',
  invalid_token_response:
    '{service} の応答を処理できませんでした。最初からログインし直してください',
  network: '{service} から応答がありませんでした。最初からログインし直してください',
  in_progress: 'このログインは別の操作で処理中です。しばらく待ってから再度お試しください',
  sign_in_again: 'このログインは完了できません。最初からログインし直してください',
  pending: 'まだサインインが完了していません',
  missing_client: 'クライアント ID とシークレットを入力してください',
  unsupported_provider: 'この提供元のサブスクリプションログインには対応していません',
  use_cli: 'この提供元はターミナルの `pnpm agent credentials login` でログインします',
  token_rejected: '提供元がコードを拒否しました。最初からやり直してください',
}

export function loginFailure(reason: string, service: string): string {
  const category = /^credential_login: (\w+)$/.exec(reason)?.[1]
  if (category === undefined) return formatFailureReason(reason)
  const words = category.startsWith('token_rejected_')
    ? '{service} にコードが拒否されました。最初からやり直してください'
    : (LOGIN_FAILURE_WORDS[category] ??
      'ログインを完了できませんでした。最初からやり直してください')
  return words.replaceAll('{service}', () => service)
}

export function usageFreshness(
  reports: readonly (UsageReport | undefined)[],
): UsageReport['freshness'] | undefined {
  let worst: UsageReport['freshness'] | undefined
  let oldest: number | null = null
  for (const report of reports) {
    const freshness = report?.freshness
    if (!freshness?.incomplete) continue
    if (!worst || freshness.pendingSources > worst.pendingSources) worst = freshness
    const at = freshness.oldestCheckedAt
    if (at !== null && (oldest === null || at < oldest)) oldest = at
  }
  return worst && { ...worst, oldestCheckedAt: oldest }
}

const DAY_MS = 86_400_000

function utcDate(time: number): string {
  return new Date(time).toISOString().split('T')[0] ?? ''
}

export const USAGE_RANGE_PRESETS = [
  { id: '7d', label: '直近7日', days: 7 },
  { id: '30d', label: '直近30日', days: 30 },
  { id: '90d', label: '直近90日', days: 90 },
] as const

export function usageRangeDays(now: Date, days: number): { from: string; through: string } {
  return { from: utcDate(now.getTime() - (days - 1) * DAY_MS), through: utcDate(now.getTime()) }
}

export function defaultUsageRange(now: Date) {
  return usageRangeDays(now, 30)
}

export function usageQueryRange(
  from: string,
  through: string,
): Pick<UsageQuery, 'from' | 'to'> | undefined {
  if (from.length !== 10 || through.length !== 10) return undefined
  const start = Date.parse(from)
  const end = Date.parse(through)
  const days = (end - start) / DAY_MS + 1
  if (!Number.isInteger(days) || days < 1 || days > 366) return undefined
  if (utcDate(start) !== from || utcDate(end) !== through) return undefined
  const to = utcDate(end + DAY_MS)
  return to.length === 10 ? { from, to } : undefined
}

export function usageLabel(
  group: Pick<UsageGroup, 'key'>,
  names: ReadonlyMap<string, string>,
  unresolvedLabel = '削除済み',
): string {
  let parts: unknown
  try {
    parts = JSON.parse(group.key)
  } catch {
    return group.key
  }
  if (!Array.isArray(parts)) return group.key
  return parts
    .map((part) =>
      part === null
        ? '（なし）'
        : typeof part === 'string'
          ? (names.get(part) ?? (validate(part) ? unresolvedLabel : part))
          : String(part),
    )
    .join(' / ')
}

export const CHECK_WORDS: Record<ConsistencyCheck, string> = {
  credential_status: '再ログインが必要な認証情報',
  coverage: '認証情報のないモデル',
  stuck_purge: '停止した削除処理',
  orphan_memory: '所有者のいない記憶',
  version_drift: '未適用の設定',
}

export const CHECKS: readonly ConsistencyCheck[] = [
  'credential_status',
  'coverage',
  'stuck_purge',
  'orphan_memory',
  'version_drift',
]

const PURGE_STEP_WORDS: Record<NonNullable<ConsistencyFacts['purgeFrom']>, string> = {
  management: '設定と権限の削除',
  memory: '記憶の削除',
  archive: '履歴とファイルの削除',
  object: '使用量の取り込み',
  done: '本体の削除',
}

const HOLD_WORDS: Record<NonNullable<ConsistencyFacts['heldBy']>, string> = {
  lease: '別の削除処理が実行中の',
  stop: 'エージェントの停止を確認できていない',
  usage: '終わっていない実行がある',
  memory_job: '記憶の処理が実行中の',
}

export function findingWords(
  finding: ConsistencyFinding,
  providers?: ReadonlyMap<string, string>,
): string {
  const facts = finding.facts
  if (facts === undefined) return finding.detail
  switch (finding.check) {
    case 'credential_status':
      if (facts.credentialStatus === 'needs_reauth')
        return facts.provider === undefined
          ? '認証情報は再ログインが必要です'
          : `${providerName(facts.provider, providers)} の認証情報は再ログインが必要です`
      break
    case 'coverage':
      return facts.provider === undefined
        ? 'モデルのプロバイダーの認証情報がありません'
        : `${providerName(facts.provider, providers)} の認証情報がありません`
    case 'stuck_purge': {
      if (facts.purgeFrom === undefined) break
      const from = PURGE_STEP_WORDS[facts.purgeFrom]
      if (facts.failure !== undefined) return `${from}で止まっていて、再開できませんでした`
      const to = facts.purgeTo
      if (to === undefined) break
      if (to === 'deleted') return `${from}から再開し、削除を終えました`
      if (facts.heldBy !== undefined) {
        const hold = HOLD_WORDS[facts.heldBy]
        return to === facts.purgeFrom
          ? `${hold}ため、${from}で止まっています`
          : `${PURGE_STEP_WORDS[to]}に進みました。${hold}ため、続きを待っています`
      }
      return to === facts.purgeFrom
        ? `${from}を再開しました。続きは次の削除処理で進めます`
        : `${from}から再開し、${PURGE_STEP_WORDS[to]}に進みました`
    }
    case 'orphan_memory':
      if (facts.agentStatus === 'unregistered')
        return '登録されていないエージェントの記憶が残っています'
      if (facts.agentStatus === 'deleted') return '削除したエージェントの記憶が残っています'
      break
    case 'version_drift': {
      const { appliedVersion: applied, currentVersion: current, repush } = facts
      if (applied === undefined || current === undefined) break
      const behind = `適用済みはバージョン ${applied} です`
      if (facts.failure !== undefined)
        return `バージョン ${current} を適用し直せませんでした。${behind}`
      if (repush === undefined) break
      if (repush.appliedVersion > applied)
        return repush.appliedVersion >= current
          ? `バージョン ${current} を適用し直しました`
          : `バージョン ${repush.appliedVersion} まで適用しました。最新はバージョン ${current} です`
      if (repush.state === 'pending')
        return `バージョン ${current} は、エージェントの処理が終わってから適用されます`
      return `バージョン ${current} を適用できませんでした。${behind}`
    }
  }
  return finding.detail
}

export function requestIds(newId: () => string = () => crypto.randomUUID()) {
  const pending = new Map<string, string>()
  return {
    for(inputs: unknown): string {
      const key = JSON.stringify(inputs)
      const existing = pending.get(key)
      if (existing !== undefined) return existing
      const id = newId()
      pending.set(key, id)
      return id
    },
    done(inputs: unknown): void {
      pending.delete(JSON.stringify(inputs))
    },
    discard(): void {
      pending.clear()
    },
  }
}

const TIME_KEY = /(At|After|Since)$/

type NameOf = (id: string) => string | undefined

export function providerName(providerId: string, providers?: ReadonlyMap<string, string>): string {
  return providers?.get(providerId) ?? providerId
}

function agentGroup(agent: AgentSummary): number {
  if (agent.status === 'deleted') return 4
  if (agent.status === 'deleting') return 3
  if (agent.status === 'archived') return 2
  return agent.kind === 'dedicated' ? 1 : 0
}

export function orderedAgents(agents: readonly AgentSummary[]): AgentSummary[] {
  return agents.toSorted((a, b) => agentGroup(a) - agentGroup(b))
}

export function namesOf(
  agents: readonly Pick<AgentSummary, 'agentId' | 'displayName'>[],
  credentials: readonly Pick<CredentialMetadata, 'credentialId' | 'provider' | 'createdAt'>[],
  servers: readonly { serverId: string; name: string }[] = [],
  providers?: ReadonlyMap<string, string>,
): NameOf {
  const numbers = credentialNumbers(credentials)
  const names = new Map<string, string>([
    ...agents.map((agent) => [agent.agentId, agent.displayName] as const),
    ...credentials.map(
      (row) =>
        [row.credentialId, credentialName(row, numbers.get(row.credentialId), providers)] as const,
    ),
    ...servers.map((server) => [server.serverId, server.name] as const),
  ])
  return (id) => names.get(id)
}

export function credentialNumbers(
  credentials: readonly Pick<CredentialMetadata, 'credentialId' | 'provider' | 'createdAt'>[],
): Map<string, number> {
  const ordered = credentials.toSorted(
    (a, b) => a.createdAt - b.createdAt || a.credentialId.localeCompare(b.credentialId),
  )
  const counts = new Map<string, number>()
  const numbers = new Map<string, number>()
  for (const row of ordered) {
    const next = (counts.get(row.provider) ?? 0) + 1
    counts.set(row.provider, next)
    numbers.set(row.credentialId, next)
  }
  return numbers
}

export function credentialName(
  row: Pick<CredentialMetadata, 'provider'>,
  number?: number,
  providers?: ReadonlyMap<string, string>,
): string {
  const label = providerName(row.provider, providers)
  return number === undefined ? label : `${label} ${number}`
}

const TARGET_WORDS: Record<string, string> = {
  agent: 'エージェント',
  credential: '認証情報',
  mcp: 'MCP サーバー',
}

const AUDIT_ACTION_WORDS: Record<string, string> = {
  'agent.create': 'エージェントを作成',
  'agent.activate': 'エージェントを有効化',
  'agent.rename': '名前を変更',
  'agent.avatar': 'アバターを変更',
  'agent.main': 'メインエージェントに設定',
  'handoff.confirm': 'ワークスペースへの引き継ぎを確定',
  'agent.pause': '一時停止',
  'agent.pause.complete': '一時停止が完了',
  'agent.resume': '再開',
  'agent.archive': 'アーカイブ',
  'agent.restore': '復元',
  'agent.delete': '削除',
  'agent.purge': '完全削除',
  'agent.purge.management': '設定と権限を削除',
  'agent.purge.memory': '記憶を削除',
  'agent.purge.archive': '履歴とファイルを削除',
  'agent.purge.object': '使用量を取り込み',
  'agent.config': '設定を保存',
  'agent.config.rollback': '設定を復元',
  'credential.put': '認証情報を登録',
  'credential.revoke': '認証情報を失効',
  'credential.modify.attempt': '認証情報の変更を試行',
  'credential.needs_reauth': '再ログインが必要',
  'credential.refresh.failed': '認証情報の更新に失敗',
  'config.update': '設定を更新',
  'system.seed': '初期設定を作成',
  'consistency.check': '整合性をチェック',
  'mcp.register': 'MCP サーバーを登録',
  'mcp.update': 'MCP サーバーを更新',
  'mcp.discover': 'MCP ツールを取得',
  'mcp.assign': 'MCP サーバーを割り当て',
  'mcp.unassign': 'MCP サーバーの割り当てを解除',
  'mcp.disable': 'MCP サーバーを無効化',
  'mcp.disconnect': 'MCP 接続を解除',
  'mcp.delete': 'MCP サーバーを削除',
  'mcp.sync_policy': 'MCP 同期ポリシーを更新',
  'mcp.oauth.start': 'OAuth 接続を開始',
  'mcp.oauth.complete': 'OAuth 接続を完了',
  'mcp.credential.create': 'MCP 認証情報を登録',
}

export const AUDIT_ACTION_OPTIONS = Object.entries(AUDIT_ACTION_WORDS)
  .map(([value, label]) => ({ value, label }))
  .sort((a, b) => a.label.localeCompare(b.label, 'ja'))

export function auditAction(action: string): string {
  return AUDIT_ACTION_WORDS[action] ?? action
}

export function auditQueryOf(filters: {
  action?: string
  source?: '' | 'operator' | 'system'
  targetId?: string
  from?: number | undefined
  to?: number | undefined
  search?: string
}): Partial<Pick<AuditQuery, 'action' | 'source' | 'targetId' | 'from' | 'to' | 'search'>> {
  const search = filters.search?.trim()
  return {
    ...(filters.action ? { action: filters.action } : {}),
    ...(filters.source ? { source: filters.source } : {}),
    ...(filters.targetId ? { targetId: filters.targetId } : {}),
    ...(filters.from === undefined ? {} : { from: filters.from }),
    ...(filters.to === undefined ? {} : { to: filters.to }),
    ...(search ? { search } : {}),
  }
}

const NAMED_TARGETS: Record<string, string> = {
  consistency: '整合性チェック',
  system: 'システム',
}

export function auditTarget(entry: { action: string; targetId: string }, name: NameOf): string {
  const known = name(entry.targetId)
  if (known !== undefined) return known
  const namedTarget = NAMED_TARGETS[entry.targetId]
  if (namedTarget !== undefined) return namedTarget
  if (!validate(entry.targetId)) return entry.targetId
  return TARGET_WORDS[entry.action.split('.')[0] ?? ''] ?? 'システム'
}

const AUDIT_DETAIL_KEYS: Record<string, string> = {
  version: 'バージョン',
  fromVersion: '復元元バージョン',
  previousAgentId: '以前のメインエージェント',
  comment: 'メモ',
  displayName: '名前',
  name: '名前',
  createdBy: '作成元',
  provider: '提供元',
  kind: '種別',
  from: '変更前',
  to: '変更後',
  purgeAfter: '完全削除予定',
  agents: 'エージェント',
  affectedAgents: '影響エージェント',
  credentialId: '認証情報',
  serverId: 'MCP サーバー',
  endpoint: '接続先',
  enabled: '有効',
  readOnly: '読み取り専用',
  toolCount: 'ツール数',
  tools: 'ツール',
  status: '状態',
  reason: '理由',
  color: '色',
  plumage: '鳥の種類',
  accessory: 'アクセサリー',
}

const AVATAR_VALUE_WORDS: Record<string, Record<string, string>> = {
  color: COLOR_WORDS,
  plumage: PLUMAGE_WORDS,
  accessory: ACCESSORY_WORDS,
}

const AUDIT_VALUE_WORDS: Record<string, string> = {
  provisioning: '準備中',
  active: '稼働中',
  paused: '一時停止',
  pausing: '一時停止中',
  archived: 'アーカイブ',
  deleting: '削除待ち',
  deleted: '削除済み',
  revoked: '失効',
  needs_reauth: '再ログインが必要',
  api_key: 'API キー',
  oauth: 'OAuth',
  subscription: 'サブスクリプション',
  mcp_oauth: 'OAuth',
  mcp_bearer: '固定接続',
}

const AUDIT_ENUM_KEYS = new Set([
  'kind',
  'status',
  'from',
  'to',
  'action',
  'source',
  'mode',
  'authMode',
  'transport',
  'state',
  'outcome',
])

export function auditDetail(
  detail: Record<string, unknown>,
  name: NameOf,
  providers?: ReadonlyMap<string, string>,
): string {
  const named = (value: unknown, translateEnum: boolean): string | undefined => {
    if (typeof value === 'boolean') return value ? 'はい' : 'いいえ'
    if (typeof value === 'string') {
      if (validate(value)) return name(value)
      return translateEnum ? (AUDIT_VALUE_WORDS[value] ?? value) : value
    }
    return String(value)
  }
  return Object.entries(detail)
    .flatMap(([key, value]) => {
      if (value === undefined || value === null) return []
      if (!Object.hasOwn(AUDIT_DETAIL_KEYS, key)) return []
      const label = AUDIT_DETAIL_KEYS[key]
      const translateEnum = AUDIT_ENUM_KEYS.has(key)
      const text =
        key === 'provider' && typeof value === 'string'
          ? providerName(value, providers)
          : key === 'comment' && typeof value === 'string'
            ? (AUTOMATIC_NOTES[value] ?? value)
            : typeof value === 'string' && AVATAR_VALUE_WORDS[key]?.[value]
              ? AVATAR_VALUE_WORDS[key][value]
              : Array.isArray(value)
                ? value.flatMap((item) => named(item, translateEnum) ?? []).join('、')
                : typeof value === 'number' && TIME_KEY.test(key)
                  ? formatTime(value)
                  : named(value, translateEnum)
      return text === undefined || text === '' ? [] : [`${label}: ${text}`]
    })
    .join(' / ')
}

export function latestOnly() {
  let last = 0
  return {
    start: (): number => ++last,
    isLatest: (run: number): boolean => run === last,
  }
}
