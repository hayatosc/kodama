/**
 * What the settings dialog says about registry rows, credentials, usage, audit, and consistency
 * findings: the words, which lifecycle moves a state allows, and how times, amounts, and usage
 * group keys are written.
 *
 * @module
 */

import { validate } from 'uuid'
import type {
  AgentStatus,
  AgentSummary,
  ConsistencyCheck,
  ConsistencyFacts,
  ConsistencyFinding,
  CredentialCoverage,
  CredentialMetadata,
  UsageGroup,
  UsageQuery,
  UsageReport,
  UsageTotals,
} from '@kodama/agents/protocol'

/** Each lifecycle state's word (docs/agents.md — Lifecycle). */
export const LIFECYCLE_WORDS: Record<AgentStatus, string> = {
  provisioning: '準備中',
  active: '稼働中',
  pausing: '停止処理中',
  paused: '一時停止',
  archived: 'アーカイブ',
  deleting: '削除待ち',
  deleted: '削除済み',
}

/** A lifecycle move the settings dialog offers. */
export type LifecycleMove = 'pause' | 'resume' | 'archive' | 'restore' | 'delete'

/** Each move's button word. */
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

/**
 * The moves a working agent's state allows, in the order the page lists them. Mirrors
 * `LIFECYCLE_MOVES` in packages/agents/src/control-plane/lifecycle.ts; the server refuses any other.
 * The last working agent that is not being deleted cannot be deleted, since only a working agent
 * can create others; while `agents` is not loaded, delete is not offered.
 */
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

/** Whether a move needs the operator to confirm it first. */
export function confirms(move: LifecycleMove): boolean {
  return move === 'delete' || move === 'archive'
}

const pad = (value: number) => String(value).padStart(2, '0')

/** A time as `2026-12-02 09:30`, in the device's time zone; `—` when there is none. */
export function formatTime(at: number | null | undefined): string {
  if (at === null || at === undefined) return '—'
  const time = new Date(at)
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`
}

/** A catalog amount in US dollars, to the cent below one dollar's hundredth. */
export function formatUsd(amount: number): string {
  return `$${amount < 0.01 && amount > 0 ? amount.toFixed(4) : amount.toFixed(2)}`
}

/**
 * One usage amount of a group, worded so it never reads as a measurement it is not: 「不明」
 * when no attempt reported anything, and 「以上」 after a lower bound, which partial
 * reports and attempts of unknown usage make it (docs/usage.md).
 */
export function usageAmount(
  group: Pick<UsageGroup, 'unknown' | 'reported' | 'partial'>,
  pick: (totals: UsageTotals) => number,
  format: (value: number) => string,
): string {
  const measured = group.reported.attempts + group.partial.attempts
  if (measured === 0 && group.unknown > 0) return '不明'
  const value = format(pick(group.reported) + pick(group.partial))
  return group.partial.attempts > 0 || group.unknown > 0 ? `${value} 以上` : value
}

/**
 * What a credential's row offers: assigning only while the key works, revoking until it is
 * revoked, and unassigning always, so the agents of a revoked key can be moved off it.
 */
export function credentialActions(status: CredentialMetadata['status']): {
  assign: boolean
  unassign: boolean
  revoke: boolean
} {
  return { assign: status === 'active', unassign: true, revoke: status !== 'revoked' }
}

/** Configuration versions read per page of the history. */
export const HISTORY_PAGE = 50

/**
 * The `before` that reads the versions older than `page`, or `undefined` when `page` was the last:
 * a page shorter than {@link HISTORY_PAGE}, or one ending at version 1, has nothing older.
 */
export function olderHistoryBefore(page: readonly { version: number }[]): number | undefined {
  if (page.length < HISTORY_PAGE) return undefined
  const oldest = Math.min(...page.map((version) => version.version))
  return oldest > 1 ? oldest : undefined
}

/**
 * The `before` of each of the first `count` older pages, each taken from the page above it as it
 * reads now, so a first page that moved on to newer versions leaves no version between the pages.
 * It stops at a page not read yet or at the last one.
 *
 * @param read - The versions of the older page read with `before`, if read.
 */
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

/** Each credential state's word. */
export const CREDENTIAL_STATUS_WORDS: Record<CredentialMetadata['status'], string> = {
  active: '有効',
  revoked: '失効',
  needs_reauth: '再ログインが必要',
}

/** Where ChatGPT sends the browser after signing in; nothing listens there for the UI. */
export const CALLBACK_PREFIX = 'http://127.0.0.1:1455/auth/callback?'

/** Whether `input` is the address ChatGPT sent the browser to, and worth sending to the server. */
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
}

/** The operator's words for a failed sign-in, from the server's `credential_login:` category. */
export function loginFailure(reason: string): string {
  const category = /^credential_login: (\w+)$/.exec(reason)?.[1]
  if (category === undefined) return reason
  if (category.startsWith('token_rejected_'))
    return `ChatGPT にコードが拒否されました（${category.slice('token_rejected_'.length)}）。最初からやり直してください`
  return LOGIN_FAILURE_WORDS[category] ?? reason
}

/**
 * The freshness to warn about across the usage pages read so far: each page reports its own as of
 * its read, so an incomplete later page makes the whole table a lower bound. The page with the
 * most pending sources is shown, its oldest check being the earliest of all; none when every page
 * is complete.
 */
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

/** The UTC date `days` days before `now`, as `YYYY-MM-DD`. */
function utcDate(now: Date, days: number): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10)
}

/** The last 30 UTC days, ending (exclusively) tomorrow, so today is included. */
export function defaultUsageRange(now: Date): Pick<UsageQuery, 'from' | 'to'> {
  return { from: utcDate(now, 29), to: utcDate(now, -1) }
}

/** What a usage group key names, with agent IDs written as their names. */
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

/** Each consistency check's name on the page (docs/agents.md — Consistency check). */
export const CHECK_WORDS: Record<ConsistencyCheck, string> = {
  credential_status: '失効した認証情報',
  coverage: '認証情報のないモデル',
  unused_grant: '未使用の権限',
  stuck_purge: '停止した削除処理',
  orphan_memory: '所有者のいない記憶',
  version_drift: '未適用の設定',
}

/** The checks in the order the page lists them. */
export const CHECKS: readonly ConsistencyCheck[] = [
  'credential_status',
  'coverage',
  'unused_grant',
  'stuck_purge',
  'orphan_memory',
  'version_drift',
]

/** What each purge step removes (docs/agents.md — Lifecycle). */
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

/**
 * A consistency finding in words, from its facts. A report stored before findings had facts, or a
 * check this page does not know, keeps the server's own text.
 */
export function findingWords(finding: ConsistencyFinding, name: NameOf): string {
  const facts = finding.facts
  if (facts === undefined) return finding.detail
  const credential =
    (finding.credentialId === undefined ? undefined : name(finding.credentialId)) ?? '認証情報'
  switch (finding.check) {
    case 'credential_status':
      if (facts.credentialStatus === 'revoked') return `${credential}が失効しています`
      if (facts.credentialStatus === 'needs_reauth') return `${credential}は再ログインが必要です`
      break
    case 'coverage':
      return facts.provider === undefined
        ? 'モデルのプロバイダーの認証情報がありません'
        : `${facts.provider} の認証情報がありません`
    case 'unused_grant':
      if (facts.unusedSince !== undefined)
        return `${formatTime(facts.unusedSince)}から${credential}を使っていません`
      break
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

/**
 * The HTML `pattern` of a slug: 1–48 lowercase letters, digits, or hyphens. Mirrors `SlugSchema`
 * in packages/agents/src/validation.ts, which also refuses UUID-shaped slugs ({@link isSlug}).
 */
export const SLUG_PATTERN = '[a-z0-9\\-]{1,48}'

/** Whether `AgentService` accepts `value` as a slug; it refuses what `uuid.validate` accepts. */
export function isSlug(value: string): boolean {
  return /^[a-z0-9-]{1,48}$/.test(value) && !validate(value)
}

/** The HTML `pattern` of a model provider name, as credential registration accepts it. */
export const PROVIDER_PATTERN = '[a-z][a-z0-9\\-]{0,63}'

/**
 * What a select shows and submits: the operator's choice while it is still offered, the first
 * option while nothing was chosen, and nothing once the choice is gone, so the operator chooses
 * again instead of acting on another option unawares.
 */
export function currentChoice(
  options: readonly string[],
  chosen: string | undefined,
): string | undefined {
  if (chosen === undefined) return options[0]
  return options.includes(chosen) ? chosen : undefined
}

/**
 * Request IDs per submission: retrying the same inputs reuses the ID, so `AgentService` replays a
 * write that committed before its answer was lost; other inputs, or the next submission after a
 * success, get a new one.
 */
export function requestIds(newId: () => string = () => crypto.randomUUID()) {
  let last: { key: string; id: string } | undefined
  return {
    /** The request ID for a submission of `inputs`. */
    for(inputs: unknown): string {
      const key = JSON.stringify(inputs)
      if (last?.key !== key) last = { key, id: newId() }
      return last.id
    },
    /** Forget the last inputs after they succeeded. */
    done(): void {
      last = undefined
    },
  }
}

/** Audit detail keys that hold a time in milliseconds since the epoch. */
const TIME_KEY = /(At|After|Since)$/

/** The name of an ID the settings pages know, such as an agent or a credential. */
export type NameOf = (id: string) => string | undefined

/** Names agents by display name and credentials by {@link credentialName}. */
export function namesOf(
  agents: readonly Pick<AgentSummary, 'agentId' | 'displayName'>[],
  credentials: readonly Pick<
    CredentialMetadata,
    'credentialId' | 'provider' | 'last4' | 'createdAt'
  >[],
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

/**
 * Each credential's number among its provider's, in the order they were registered. Credentials
 * are revoked but never removed, so a number keeps naming the same credential.
 */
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

/**
 * A credential as the settings pages name it: its provider, its number from
 * {@link credentialNumbers} when known, and the last characters of the key, as in
 * `openai 2（…a1b2）`.
 */
export function credentialName(
  row: Pick<CredentialMetadata, 'provider' | 'last4'>,
  number?: number,
): string {
  const name = number === undefined ? row.provider : `${row.provider} ${number}`
  return row.last4 === '' ? name : `${name}（…${row.last4}）`
}

/** What an audit target is called when it has no name: its kind, read from the action. */
const TARGET_WORDS: Record<string, string> = {
  agent: 'エージェント',
  credential: '認証情報',
  mcp: 'MCP サーバー',
}

/** An audit row's target by name; an ID with no name is called by its kind, never shown. */
export function auditTarget(entry: { action: string; targetId: string }, name: NameOf): string {
  const known = name(entry.targetId)
  if (known !== undefined) return known
  if (!validate(entry.targetId)) return entry.targetId
  return TARGET_WORDS[entry.action.split('.')[0] ?? ''] ?? 'システム'
}

/**
 * An audit row's detail as one line, with times written as times, IDs written as names, and a key
 * fingerprint cut to its end; an ID with no name is left out. It never holds secrets.
 */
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

/** What the revocation dialog shows and the revocation is checked against. */
export interface RevokeImpact {
  /** Agents whose newest version selects the credential. */
  selecting: string[]
  /** Granted agents that may still run an older version that selects it. */
  maybe: string[]
  /** Whether `maybe` is every other granted agent because the agent list could not be read. */
  pendingUnknown: boolean
  /**
   * What the server compares at revocation: the agents selecting it, those granted it, and those
   * warned about as possibly running an older version; a granted agent left out of the warning
   * that has an unapplied version by then refuses the revocation.
   */
  reviewed: { references: string[]; grants: string[]; pending: string[] }
}

/**
 * Who revoking a credential stops: the agents whose newest version selects it, and the granted
 * agents that have not applied their newest version yet and so may still run an older one that
 * selects it. Without a fresh agent list, every other granted agent is counted as possibly
 * affected, as is a granted agent the list does not have.
 */
export function revokeImpact(
  coverage: Pick<CredentialCoverage, 'references' | 'agents'>,
  agents: readonly Pick<AgentSummary, 'agentId' | 'pending'>[] | undefined,
): RevokeImpact {
  const selecting = [...new Set(coverage.references.map((ref) => ref.agentId))]
  const settled = new Set(
    (agents ?? []).filter((agent) => !agent.pending).map((agent) => agent.agentId),
  )
  const maybe = coverage.agents.filter((id) => !selecting.includes(id) && !settled.has(id))
  return {
    selecting,
    maybe,
    pendingUnknown: agents === undefined,
    reviewed: { references: selecting, grants: [...coverage.agents], pending: maybe },
  }
}

/**
 * Numbers successive starts of the same asynchronous read, so only the latest may apply its
 * result, whatever order the reads finish in.
 */
export function latestOnly() {
  let last = 0
  return {
    /** Start a read and get its number. */
    start: (): number => ++last,
    /** Whether `run` is still the latest read started. */
    isLatest: (run: number): boolean => run === last,
  }
}

/**
 * The agents a credential is offered to: every listed one while it can be assigned, and once it
 * cannot, only those that select it or hold its grant, the ones unassigning still changes.
 *
 * @param agents - The listed agents, `undefined` until the list is read.
 * @returns `undefined` until both the list and, once the credential cannot be assigned, its
 *   holders are read, which is not the same as none.
 */
export function credentialTargets<T extends { agentId: string }>(
  agents: readonly T[] | undefined,
  assignable: boolean,
  coverage: Pick<CredentialCoverage, 'references' | 'agents'> | undefined,
): T[] | undefined {
  if (agents === undefined) return undefined
  if (assignable) return [...agents]
  if (coverage === undefined) return undefined
  const holders = new Set([...coverage.agents, ...coverage.references.map((ref) => ref.agentId)])
  return agents.filter((agent) => holders.has(agent.agentId))
}
