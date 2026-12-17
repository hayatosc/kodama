import { validate } from 'uuid'
import type {
  AgentStatus,
  AgentSummary,
  ConsistencyCheck,
  ConsistencyFacts,
  ConsistencyFinding,
  CredentialMetadata,
  UsageGroup,
  UsageQuery,
  UsageReport,
  UsageTotals,
} from '@kodama/agents/protocol'

type EditableName = { displayName: string; slug: string }

export function changedName(base: EditableName, draft: EditableName): Partial<EditableName> {
  const displayName = draft.displayName.trim()
  const slug = draft.slug.trim()
  return {
    ...(displayName === base.displayName ? {} : { displayName }),
    ...(slug === base.slug ? {} : { slug }),
  }
}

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

const pad = (value: number) => String(value).padStart(2, '0')

export function formatTime(at: number | null | undefined): string {
  if (at === null || at === undefined) return '—'
  const time = new Date(at)
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`
}

const lowerBoundUsd = (digits: number) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    useGrouping: false,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    roundingMode: 'floor',
  })
const centLowerBound = lowerBoundUsd(2)
const subCentLowerBound = lowerBoundUsd(4)

export function formatUsd(amount: number, lowerBound = false): string {
  const subCent = amount < 0.01 && amount > 0
  if (lowerBound) return (subCent ? subCentLowerBound : centLowerBound).format(amount)
  return `$${amount.toFixed(subCent ? 4 : 2)}`
}

export function usageAmount(
  group: Pick<UsageGroup, 'unknown' | 'reported' | 'partial'>,
  pick: (totals: UsageTotals) => number,
  format: (value: number, lowerBound: boolean) => string,
): string {
  const measured = group.reported.attempts + group.partial.attempts
  if (measured === 0 && group.unknown > 0) return '不明'
  const lowerBound = group.partial.attempts > 0 || group.unknown > 0
  const value = format(pick(group.reported) + pick(group.partial), lowerBound)
  return lowerBound ? `${value} 以上` : value
}

export const HISTORY_PAGE = 50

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
  invalid_url: 'URL 全体を貼り付けてください',
  wrong_redirect: `${CALLBACK_PREFIX.slice(0, -1)} の URL ではありません`,
  authorization_rejected: 'ChatGPT へのサインインが拒否されました',
  missing_code: 'URL に code が含まれていません',
  state_mismatch: '別のログインの URL です。このログインで開いたページの URL を貼り付けてください',
  missing_client_id: 'URL に client_id が含まれていません',
  missing_scope: 'サブスクリプションの利用が許可されませんでした。最初からログインし直してください',
  invalid_token_response: 'ChatGPT の応答を処理できませんでした。最初からログインし直してください',
  network: 'ChatGPT から応答がありませんでした。最初からログインし直してください',
  in_progress: 'このログインは別の操作で処理中です。しばらく待ってから再度お試しください',
  sign_in_again: 'このログインは完了できません。最初からログインし直してください',
  pending: 'まだサインインが完了していません',
  missing_client: 'クライアント ID とシークレットを入力してください',
  unsupported_provider: 'この提供元のサブスクリプションログインには対応していません',
  use_cli: 'この提供元はターミナルの `pnpm agent credentials login` でログインします',
  token_rejected: '提供元がコードを拒否しました。最初からやり直してください',
}

export function loginFailure(reason: string): string {
  const category = /^credential_login: (\w+)$/.exec(reason)?.[1]
  if (category === undefined) return reason
  if (category.startsWith('token_rejected_'))
    return `ChatGPT にコードが拒否されました（${category.slice('token_rejected_'.length)}）。最初からやり直してください`
  return LOGIN_FAILURE_WORDS[category] ?? reason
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

function utcDate(now: Date, days: number): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10)
}

export function defaultUsageRange(now: Date): Pick<UsageQuery, 'from' | 'to'> {
  return { from: utcDate(now, 29), to: utcDate(now, -1) }
}

export function usageLabel(
  group: Pick<UsageGroup, 'key'>,
  names: ReadonlyMap<string, string>,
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
          ? (names.get(part) ?? part)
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

export function findingWords(finding: ConsistencyFinding): string {
  const facts = finding.facts
  if (facts === undefined) return finding.detail
  switch (finding.check) {
    case 'credential_status':
      if (facts.credentialStatus === 'needs_reauth')
        return facts.provider === undefined
          ? '認証情報は再ログインが必要です'
          : `${facts.provider} の認証情報は再ログインが必要です`
      break
    case 'coverage':
      return facts.provider === undefined
        ? 'モデルのプロバイダーの認証情報がありません'
        : `${facts.provider} の認証情報がありません`
    case 'stuck_purge': {
      if (facts.purgeFrom === undefined) break
      const from = PURGE_STEP_WORDS[facts.purgeFrom]
      if (facts.failure !== undefined)
        return `${from}で止まっていて、再開できませんでした（${facts.failure}）`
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
        return `バージョン ${current} を適用し直せませんでした（${facts.failure}）。${behind}`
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

export const SLUG_PATTERN = '[a-z0-9\\-]{1,48}'

export function isSlug(value: string): boolean {
  return /^[a-z0-9-]{1,48}$/.test(value) && !validate(value)
}

export const PROVIDER_PATTERN = '[a-z][a-z0-9\\-]{0,63}'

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

export function namesOf(
  agents: readonly Pick<AgentSummary, 'agentId' | 'displayName'>[],
  credentials: readonly Pick<CredentialMetadata, 'credentialId' | 'provider' | 'createdAt'>[],
): NameOf {
  const numbers = credentialNumbers(credentials)
  const names = new Map<string, string>([
    ...agents.map((agent) => [agent.agentId, agent.displayName] as const),
    ...credentials.map(
      (row) => [row.credentialId, credentialName(row, numbers.get(row.credentialId))] as const,
    ),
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

export function credentialName(row: Pick<CredentialMetadata, 'provider'>, number?: number): string {
  return number === undefined ? row.provider : `${row.provider} ${number}`
}

const TARGET_WORDS: Record<string, string> = {
  agent: 'エージェント',
  credential: '認証情報',
  mcp: 'MCP サーバー',
}

export function auditTarget(entry: { action: string; targetId: string }, name: NameOf): string {
  const known = name(entry.targetId)
  if (known !== undefined) return known
  if (!validate(entry.targetId)) return entry.targetId
  return TARGET_WORDS[entry.action.split('.')[0] ?? ''] ?? 'システム'
}

export function auditDetail(detail: Record<string, unknown>, name: NameOf): string {
  const named = (value: unknown): string | undefined =>
    typeof value === 'string' && validate(value) ? name(value) : String(value)
  return Object.entries(detail)
    .flatMap(([key, value]) => {
      const text = Array.isArray(value)
        ? value.flatMap((item) => named(item) ?? []).join(', ')
        : typeof value === 'number' && TIME_KEY.test(key)
          ? formatTime(value)
          : key === 'fingerprint' && typeof value === 'string'
            ? `…${value.slice(-8)}`
            : named(value)
      return text === undefined || text === '' ? [] : [`${key}: ${text}`]
    })
    .join('  ')
}

export function latestOnly() {
  let last = 0
  return {
    start: (): number => ++last,
    isLatest: (run: number): boolean => run === last,
  }
}
