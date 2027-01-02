import { validate } from 'uuid'
import { ACCESSORY_WORDS, COLOR_WORDS, PLUMAGE_WORDS } from '#entities/agent/model/avatar.js'
import { formatTime } from './format.js'
import { providerName, type NameOf } from './names.js'
import type { AuditQuery } from '@kodama/agents/protocol'

const TIME_KEY = /(At|After|Since)$/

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

const HIDDEN_AUDIT_KEYS = new Set([
  'fingerprint',
  'requestId',
  'expectedVersion',
  'expectedRevision',
  'generation',
  'handoffKey',
  'transactionId',
  'catalogDigest',
  'shortId',
  'digest',
  'revision',
])

const AUDIT_DETAIL_KEYS: Record<string, string> = {
  version: 'バージョン',
  fromVersion: '復元元バージョン',
  previousAgentId: '以前のメインエージェント',
  comment: 'メモ',
  displayName: '名前',
  name: '名前',
  slug: 'スラッグ',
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
      if (HIDDEN_AUDIT_KEYS.has(key) || value === undefined || value === null) return []
      const label = AUDIT_DETAIL_KEYS[key] ?? key
      const translateEnum = AUDIT_ENUM_KEYS.has(key)
      const text =
        key === 'provider' && typeof value === 'string'
          ? providerName(value, providers)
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
