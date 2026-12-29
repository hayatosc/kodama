import * as v from 'valibot'
/**
 * Client-safe schemas, callback outcome parsing, and operator wording for MCP servers and OAuth 2.1.
 *
 * @module
 */
import { formatFailureReason } from '#shared/api/failure.js'
export { MCP_PRESETS, findMcpPreset } from '@kodama/agents/mcp-presets'

const SqlBool = v.union([
  v.boolean(),
  v.pipe(
    v.union([v.literal(0), v.literal(1)]),
    v.transform((value) => value === 1),
  ),
])
const Uuid = v.pipe(v.string(), v.uuid())
const HttpsUrl = v.pipe(
  v.string(),
  v.check((value) => {
    try {
      return new URL(value).protocol === 'https:'
    } catch {
      return false
    }
  }),
)

/** Public client ID metadata document returned by `AgentService.mcpAuth({ operation: 'metadata' })`. */
export const McpClientDocumentSchema = v.object({
  client_id: HttpsUrl,
  client_name: v.string(),
  redirect_uris: v.array(HttpsUrl),
  grant_types: v.array(v.string()),
  response_types: v.array(v.string()),
  token_endpoint_auth_method: v.literal('none'),
})

export type McpClientDocument = v.InferOutput<typeof McpClientDocumentSchema>

/** One MCP server registration row from `mcp_servers`. */
export const McpServerSchema = v.object({
  serverId: Uuid,
  shortId: v.string(),
  name: v.string(),
  endpoint: v.string(),
  enabled: SqlBool,
  revision: v.number(),
  catalogDigest: v.nullable(v.string()),
  catalogVersion: v.number(),
  inspectedAt: v.nullable(v.number()),
  inspectionError: v.nullable(v.string()),
  stale: SqlBool,
  iconDataUrl: v.optional(v.nullable(v.string()), null),
  syncEnabled: v.optional(SqlBool, false),
  syncToolIdsJson: v.optional(v.nullable(v.string()), null),
  syncReadOnly: v.optional(SqlBool, true),
  syncCredentialId: v.optional(v.nullable(Uuid), null),
  syncVersion: v.optional(v.number(), 0),
  createdAt: v.number(),
  updatedAt: v.number(),
})

export type McpServer = v.InferOutput<typeof McpServerSchema>

/** One reviewed tool definition row from `mcp_tools`. */
export const McpToolSchema = v.object({
  toolId: Uuid,
  serverId: Uuid,
  remoteName: v.string(),
  modelName: v.string(),
  serverRevision: v.number(),
  digest: v.string(),
  definitionJson: v.string(),
  rejection: v.nullable(v.string()),
  present: SqlBool,
})

export type McpTool = v.InferOutput<typeof McpToolSchema>

/** Credential metadata for one MCP server without any token or secret material. */
export const McpServerCredentialSchema = v.object({
  credentialId: Uuid,
  kind: v.picklist(['mcp_bearer', 'mcp_oauth']),
  status: v.picklist(['active', 'revoked', 'needs_reauth']),
  expiresAt: v.nullable(v.number()),
  authState: v.nullable(v.picklist(['reauth_required', 'scope_required', 'outcome_unknown'])),
  revision: v.number(),
  expiryKnown: v.boolean(),
})

export type McpServerCredential = v.InferOutput<typeof McpServerCredentialSchema>

/** Recent OAuth transaction row for one MCP server. */
export const McpOAuthTransactionSchema = v.object({
  transactionId: Uuid,
  status: v.picklist(['pending', 'exchanging', 'completed', 'denied', 'reauth_required']),
  expiresAt: v.number(),
})

export type McpOAuthTransaction = v.InferOutput<typeof McpOAuthTransactionSchema>

/** Server management status returned by `AgentService.mcpManage({ operation: 'status' })`. */
export const McpManageStatusSchema = v.object({
  server: McpServerSchema,
  tools: v.array(McpToolSchema),
})

/** Server OAuth status returned by `AgentService.mcpAuth({ operation: 'status' })`. */
export const McpAuthStatusSchema = v.object({
  credentials: v.array(McpServerCredentialSchema),
  transactions: v.array(McpOAuthTransactionSchema),
})

/** Consent summary and authorization URL returned by `AgentService.mcpAuth({ operation: 'begin' })`. */
export const McpOAuthStartSchema = v.object({
  transactionId: Uuid,
  authorizationUrl: HttpsUrl,
  expiresAt: v.number(),
  consent: v.object({
    serverId: Uuid,
    resource: v.string(),
    issuer: v.string(),
    clientId: v.string(),
    scope: v.string(),
    redirectUri: v.string(),
  }),
})

export type McpOAuthStart = v.InferOutput<typeof McpOAuthStartSchema>

const McpSetupSchema = v.variant('setup', [
  v.object({ setup: v.literal('public') }),
  v.object({
    setup: v.literal('issuer'),
    issuers: v.array(HttpsUrl),
    publicAvailable: v.boolean(),
  }),
  v.object({
    setup: v.literal('client'),
    issuer: HttpsUrl,
    method: v.picklist(['none', 'client_secret_basic', 'client_secret_post']),
    scope: v.string(),
  }),
])
export type McpSetup = v.InferOutput<typeof McpSetupSchema>
export const McpPreparationSchema = v.union([McpOAuthStartSchema, McpSetupSchema])

/** Outcome of resuming chat-initiated discovery after OAuth or credential attachment. */
export const McpDiscoveryOutcomeSchema = v.picklist(['discovered', 'pending', 'failed'])

export type McpDiscoveryOutcome = v.InferOutput<typeof McpDiscoveryOutcomeSchema>

/** Result of `AgentService.mcpAuth({ operation: 'complete' })`. */
export const McpOAuthCompleteSchema = v.variant('status', [
  v.object({
    status: v.literal('denied'),
    transactionId: v.optional(Uuid),
    serverId: v.optional(Uuid),
  }),
  v.object({
    status: v.literal('completed'),
    transactionId: v.optional(Uuid),
    serverId: v.optional(Uuid),
    requestId: v.nullable(v.string()),
    credentialId: Uuid,
    expiryKnown: v.boolean(),
    discovery: v.optional(McpDiscoveryOutcomeSchema),
  }),
])

export type McpOAuthComplete = v.InferOutput<typeof McpOAuthCompleteSchema>

/** Result of `AgentService.mcpAuth({ operation: 'attach' })`. */
export const McpAttachResultSchema = v.object({
  status: v.literal('completed'),
  requestId: Uuid,
  credentialId: Uuid,
  discovery: McpDiscoveryOutcomeSchema,
})

export type McpAttachResult = v.InferOutput<typeof McpAttachResultSchema>

/** Result of `AgentService.mcpManage({ operation: 'discover' })`. */
export const McpDiscoverResultSchema = v.object({
  serverId: Uuid,
  catalogDigest: v.string(),
  inspectedAt: v.number(),
  iconDataUrl: v.optional(v.nullable(v.string()), null),
  tools: v.array(McpToolSchema),
})

/** Result of `AgentService.mcpManage({ operation: 'bearer' })`. */
export const McpBearerResultSchema = v.object({
  credentialId: Uuid,
  status: v.literal('active'),
  expiryKnown: v.boolean(),
})

/** Result of `AgentService.mcpAuth({ operation: 'client' })`. */
export const McpClientRegistrationResultSchema = v.object({
  registrationId: Uuid,
})

/** Result of `AgentService.mcpAuth({ operation: 'initial-token' })`. */
export const McpInitialTokenResultSchema = v.object({
  credentialId: Uuid,
})

/** Result of `AgentService.mcpManage({ operation: 'disconnect' })`. */
export const McpDisconnectResultSchema = v.object({
  status: v.literal('revoked'),
  externalRevocation: v.picklist(['unavailable', 'succeeded', 'failed']),
})

export type McpDisconnectResult = v.InferOutput<typeof McpDisconnectResultSchema>

/** Result of `AgentService.mcpManage({ operation: 'assign' | 'unassign' })`. */
export const McpAssignResultSchema = v.object({
  agentId: Uuid,
  version: v.number(),
  apply: v.optional(
    v.object({
      state: v.picklist(['applied', 'pending', 'stale', 'failed']),
      appliedVersion: v.number(),
    }),
  ),
})

export type McpAssignResult = v.InferOutput<typeof McpAssignResultSchema>

/** Per-server live connection & tool summary shown in the MCP catalog list. */
export const McpServerSummarySchema = v.object({
  authStatus: v.picklist(['connected', 'needs_reauth', 'unconnected', 'unknown']),
  activeToolCount: v.number(),
  totalToolCount: v.number(),
})

export type McpServerSummary = v.InferOutput<typeof McpServerSummarySchema>

export function mcpConnectionStatus(
  credentials: readonly Pick<McpServerCredential, 'status'>[],
): McpServerSummary['authStatus'] {
  if (credentials.some((item) => item.status === 'active')) return 'connected'
  if (credentials.some((item) => item.status === 'needs_reauth')) return 'needs_reauth'
  return 'unconnected'
}

/** Outcome of callback-side tool synchronization for non-chat OAuth flows. */
export const McpSyncOutcomeSchema = v.picklist([
  'synced',
  'pending',
  'disabled',
  'partial',
  'failed',
])

export type McpSyncOutcome = v.InferOutput<typeof McpSyncOutcomeSchema>

/** Result of synchronizing an MCP server's discovered tools across all active working agents. */
export const McpSyncResultSchema = v.object({
  server: McpServerSchema,
  tools: v.array(McpToolSchema),
  enabledToolIds: v.array(Uuid),
  assignedAgents: v.number(),
  committedAgents: v.number(),
  appliedAgents: v.number(),
  pendingAgents: v.number(),
  failedAgents: v.number(),
  readOnly: v.boolean(),
})

export type McpSyncResult = v.InferOutput<typeof McpSyncResultSchema>

/** Summary of an agent's current selections for one MCP server. */
export interface McpAgentAssignmentSummary {
  agentId: string
  displayName: string
  status: string
  credentialId: string
  readOnly: boolean
  toolIds: string[]
  modelNames: string[]
}

const McpToolIdsArraySchema = v.array(Uuid)

/** Safely parse a server's stored `syncToolIdsJson` JSON array. */
export function parseMcpSyncToolIds(json: string | null): string[] | undefined {
  if (json === null) return undefined
  try {
    const parsed = v.safeParse(McpToolIdsArraySchema, JSON.parse(json))
    return parsed.success ? parsed.output : undefined
  } catch {
    return undefined
  }
}

/** Fixed closed-set outcomes shown on `/auth/mcp/result`; never carries external text. */
export const MCP_CALLBACK_OUTCOMES = [
  'completed',
  'denied',
  'invalid_callback',
  'binding_changed',
  'consumed',
  'scope_changed',
  'reauth_required',
  'failed',
] as const

export type McpCallbackOutcome = (typeof MCP_CALLBACK_OUTCOMES)[number]

const McpCallbackOutcomeSchema = v.picklist(MCP_CALLBACK_OUTCOMES)

/** Parse `/auth/mcp/result` query params strictly against closed outcome enums. */
export function parseMcpCallbackResult(searchParams: Pick<URLSearchParams, 'get'>): {
  outcome: McpCallbackOutcome
  transactionId?: string
  discovery?: McpDiscoveryOutcome
  sync?: McpSyncOutcome
} {
  const parsedOutcome = v.safeParse(McpCallbackOutcomeSchema, searchParams.get('outcome'))
  const outcome = parsedOutcome.success ? parsedOutcome.output : 'failed'
  const parsedTx = v.safeParse(Uuid, searchParams.get('tx'))
  const transactionId = parsedTx.success ? parsedTx.output : undefined
  if (outcome !== 'completed') return { outcome, ...(transactionId ? { transactionId } : {}) }
  const parsedDiscovery = v.safeParse(McpDiscoveryOutcomeSchema, searchParams.get('discovery'))
  const parsedSync = v.safeParse(McpSyncOutcomeSchema, searchParams.get('sync'))
  return {
    outcome,
    ...(transactionId ? { transactionId } : {}),
    ...(parsedDiscovery.success ? { discovery: parsedDiscovery.output } : {}),
    ...(parsedSync.success ? { sync: parsedSync.output } : {}),
  }
}

/** Safely extract the external description string from a reviewed `definitionJson` payload. */
export function mcpToolDescription(definitionJson: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(definitionJson)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'description' in parsed &&
      typeof parsed.description === 'string'
    ) {
      const trimmed = parsed.description.trim()
      return trimmed.length > 0 ? trimmed : undefined
    }
    return undefined
  } catch {
    return undefined
  }
}

export const MCP_OAUTH_BROADCAST_CHANNEL = 'kodama:mcp-oauth'

export const McpOAuthBroadcastSchema = v.object({
  type: v.literal('kodama:mcp-oauth-result'),
  transactionId: Uuid,
  outcome: McpCallbackOutcomeSchema,
  discovery: v.optional(McpDiscoveryOutcomeSchema),
  sync: v.optional(McpSyncOutcomeSchema),
})

export type McpOAuthBroadcast = v.InferOutput<typeof McpOAuthBroadcastSchema>

const SAFE_ICON_DATA_URL_PATTERN = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/u

const SERVER_RING_CLASSES = [
  'border-agent-blue',
  'border-agent-teal',
  'border-agent-violet',
  'border-agent-green',
  'border-agent-plum',
  'border-agent-orange',
  'border-agent-sky',
  'border-agent-pink',
] as const

/** Allow only worker-canonicalized base64 raster icon data URIs in UI image tags. */
export function isSafeMcpIconDataUrl(value: string | null | undefined): value is string {
  return (
    typeof value === 'string' && value.length <= 128_000 && SAFE_ICON_DATA_URL_PATTERN.test(value)
  )
}

/** Pick 1-2 readable monogram characters from the MCP server display name or hostname. */
export function mcpServerInitials(name: string, endpoint: string): string {
  const trimmed = name.trim()
  let source = trimmed
  if (!source) {
    try {
      source = new URL(endpoint).hostname.replace(/^www\./iu, '')
    } catch {
      source = 'M'
    }
  }
  const first = Array.from(source)[0] ?? 'M'
  return first.toUpperCase()
}

/** Deterministically pick an accent ring token for fallback MCP server badges. */
export function mcpServerRingClass(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  }
  return SERVER_RING_CLASSES[hash % SERVER_RING_CLASSES.length] ?? SERVER_RING_CLASSES[0]
}

export const MCP_CREDENTIAL_KIND_WORDS: Record<McpServerCredential['kind'], string> = {
  mcp_oauth: 'OAuth',
  mcp_bearer: '固定接続（Bearer または認証なし）',
}

export const MCP_AUTH_STATE_WORDS: Record<NonNullable<McpServerCredential['authState']>, string> = {
  reauth_required: '再認可が必要',
  scope_required: '追加スコープの認可が必要',
  outcome_unknown: '更新結果が不明（再認可が必要）',
}

export const MCP_TRANSACTION_STATUS_WORDS: Record<McpOAuthTransaction['status'], string> = {
  pending: '認可待ち',
  exchanging: '交換中',
  completed: '完了',
  denied: '拒否',
  reauth_required: '失敗（再認可が必要）',
}

export const MCP_CALLBACK_OUTCOME_WORDS: Record<
  McpCallbackOutcome,
  { title: string; description: string; tone: 'live' | 'neutral' | 'destructive' }
> = {
  completed: {
    title: 'MCP の OAuth 認可が完了しました',
    description: '認証情報は暗号化して保存されました。',
    tone: 'live',
  },
  denied: {
    title: 'OAuth 認可がキャンセルされました',
    description: '認可サーバーでアクセスが許可されませんでした。認証情報は保存されていません。',
    tone: 'neutral',
  },
  invalid_callback: {
    title: 'コールバックを検証できませんでした',
    description:
      'state、ブラウザ確認用 Cookie、または期限が一致しません。同じブラウザで最初から接続をやり直してください。',
    tone: 'destructive',
  },
  binding_changed: {
    title: '認可中の設定または発行元が一致しません',
    description:
      '認可サーバーの情報、リダイレクト先、または MCP サーバーの設定が開始時と一致しません。設定を確認してやり直してください。',
    tone: 'destructive',
  },
  consumed: {
    title: 'このコールバックはすでに処理済みです',
    description:
      '認可レスポンスは 1 回のみ使用できます。URL を再読み込みせず、MCP 設定から現在の状態を確認してください。',
    tone: 'neutral',
  },
  scope_changed: {
    title: '要求外のスコープが付与されました',
    description:
      '認可サーバーが同意画面で示した範囲を超えるスコープを返したため、トークンの保存を拒否しました。',
    tone: 'destructive',
  },
  reauth_required: {
    title: 'トークンの交換を完了できませんでした',
    description:
      '認可コードの交換に失敗したか期限が切れています。MCP 設定からもう一度 OAuth 接続を開始してください。',
    tone: 'destructive',
  },
  failed: {
    title: 'OAuth 認可を完了できませんでした',
    description:
      'コールバックの処理中にエラーが発生しました。時間をおいて MCP 設定から再度接続してください。',
    tone: 'destructive',
  },
}

export const MCP_DISCOVERY_OUTCOME_WORDS: Record<McpDiscoveryOutcome, string> = {
  discovered: 'チャットから依頼されたツール一覧の取得も完了し、元の会話へ確認通知を送りました。',
  pending:
    '認証情報の保存は完了しましたが、チャット依頼のツール一覧取得は保留中です。バックグラウンドで再試行されるか、下の設定画面から手動で取得できます。',
  failed:
    '認証情報の保存は完了しましたが、チャット依頼のツール一覧取得は完了できませんでした。設定画面からツール一覧の取得をお試しください。',
}

export const MCP_SYNC_OUTCOME_WORDS: Record<McpSyncOutcome, string> = {
  synced: '認証情報の保存とツール一覧の取得、アクティブなエージェントへの同期まで完了しました。',
  pending:
    '認証情報の保存とツール一覧の取得・設定保存は完了しました。一部のエージェントへの反映はバックグラウンドで順次行われます。',
  disabled:
    '認証情報の保存とツール一覧の取得は完了しましたが、サーバーが無効のためエージェントへはまだ同期されていません。MCP 設定画面で有効にすると反映されます。',
  partial:
    '認証情報の保存と一部のエージェントへの同期は完了しましたが、一部のエージェントへの反映に失敗しました。MCP 設定画面で状態を確認し、必要に応じて再同期してください。',
  failed:
    '認証情報の保存は完了しましたが、ツール一覧の取得またはエージェントへの同期を完了できませんでした。MCP 設定画面から再試行してください。',
}

const MCP_ERROR_WORDS: Record<string, string> = {
  mcp_endpoint_in_use: 'このエンドポイントは別の MCP サーバーに登録されています。',
  mcp_endpoint_invalid:
    '公開 HTTPS のエンドポイント URL を入力してください（クエリやフラグメントは不可です）。',
  mcp_ui_origin_invalid:
    '接続先の公開 HTTPS URL が設定されていないか不正なため、Web UI の OAuth 機能は無効化されています。',
  mcp_server_not_found: '指定された MCP サーバーが見つかりません。',
  mcp_discovery_required: '有効にするには、まずツール一覧を取得して内容を確認してください。',
  mcp_auth_required: '認証が必要です。OAuth で接続するか Bearer トークンを登録してください。',
  mcp_scope_required: 'サーバーが必要とする権限（スコープ）が不足しています。再認可してください。',
  mcp_reauth_required: '認証情報の有効期限切れまたは交換失敗のため、再認可が必要です。',
  mcp_auth_discovery_failed:
    'MCP サーバーまたは認可サーバーの OAuth メタデータを取得できませんでした。',
  mcp_resource_mismatch:
    'サーバーの認証メタデータに含まれるリソース URL がサーバー URL と一致しません。',
  mcp_issuer_selection_required:
    '認可サーバー（Issuer）を特定できません。高度な認証設定で認可サーバーの URL を指定してください。',
  mcp_issuer_mismatch: '認可サーバーのメタデータの issuer が指定値と一致しません。',
  mcp_oauth_unsupported:
    '認可サーバーが OAuth 2.1（PKCE S256 / Authorization Code）に対応していません。',
  mcp_client_registration_required:
    'OAuth クライアント登録が必要です。事前登録クライアントまたは DCR 初期登録トークンを設定してください。',
  mcp_client_binding_invalid:
    'OAuth クライアント設定と認可サーバーの認証方式・リダイレクト先が一致しません。',
  mcp_client_invalid:
    'OAuth クライアント設定が正しくありません。認証方式とシークレットを確認してください。',
  mcp_client_registration_failed: '動的クライアント登録（DCR）に失敗しました。',
  mcp_client_secret_required: 'この認証方式にはクライアントシークレットが必要です。',
  mcp_redirect_invalid: 'リダイレクト URI が正規の UI コールバック URL と一致しません。',
  mcp_redirect_mismatch:
    '動的登録レスポンスの redirect_uris が UI コールバック URL と一致しません。',
  mcp_auth_binding_changed:
    '認可開始後にサーバーの設定が変更されました。もう一度接続してください。',
  mcp_auth_binding_invalid: '保存されている OAuth バインディングまたは初期トークンが無効です。',
  mcp_auth_request_invalid: 'OAuth リクエストのパラメータが不正です。',
  mcp_auth_callback_invalid: 'コールバックの検証に失敗しました。最初からやり直してください。',
  mcp_auth_callback_consumed: 'この認可コールバックはすでに処理済みです。',
  mcp_scope_changed: '認可サーバーが要求外のスコープを返したため拒否しました。',
  mcp_registration_expired: 'チャットからの登録リクエストが期限切れか、すでに完了しています。',
  mcp_registration_changed: 'チャットからの登録リクエスト中にサーバー状態が変更されました。',
  mcp_credential_unavailable: '指定された認証情報が見つからないか利用できません。',
  mcp_secret_invalid: 'トークンまたはシークレットの形式・文字長が不正です。',
  mcp_agent_unavailable: '選択したエージェントは現在稼働中ではないため割り当てできません。',
  mcp_agent_config_missing: 'エージェントの設定が見つかりません。',
  mcp_assignment_revoked:
    'このツールの割り当てが解除されています。MCP 設定でツールと認証情報を確認してください。',
  mcp_tool_disabled: 'このツールは無効になっています。',
  mcp_schema_changed:
    'ツールの定義が変更されました。MCP 設定でツール一覧を再取得して確認してください。',
  mcp_concurrency_limit:
    'ツールの同時実行数が上限に達しました。実行中の処理が終わってからやり直してください。',
  mcp_initialize_rejected: 'MCP サーバーに接続を拒否されました。',
  mcp_session_expired: 'MCP サーバーとの接続が切れました。もう一度お試しください。',
  mcp_catalog_changed:
    'ツール一覧が更新されました。画面を更新して最新のツールを選び直してください。',
  mcp_catalog_invalid: 'MCP サーバーから返されたツール一覧の形式が不正です。',
  mcp_catalog_limit: 'ツール数またはレスポンスサイズが上限を超えています。',
  mcp_tool_unavailable: '選択されたツールに利用不可または却下された定義が含まれています。',
  mcp_tool_selection_stale:
    'ツール一覧が変更されたため保存できませんでした。ツール一覧を再取得して選び直してください。',
  mcp_sync_reconcile_failed:
    '有効化前の既存ツール割り当ての整理に失敗しました。状態を確認して再試行してください。',
  mcp_selection_invalid: '割り当てるツールの選択が不正です。',
  mcp_server_changed: '処理中に MCP サーバーの設定が変更されました。',
  mcp_protocol_unsupported:
    'MCP サーバーが Streamable HTTP（2025-11-25）と tools 機能に対応していません。',
  mcp_remote_error: 'MCP サーバーから JSON-RPC エラーが返されました。',
  mcp_result_invalid: 'MCP サーバーからの応答を解釈できませんでした。',
  mcp_server_request_unsupported: 'サポートされていないサーバー発信リクエストが含まれていました。',
  mcp_timeout: 'MCP サーバーまたは認可サーバーへの接続がタイムアウトしました。',
  mcp_unavailable: 'MCP サーバーに接続できませんでした。',
  mcp_outcome_unknown: '通信結果を確認できませんでした。サーバー側で処理された可能性があります。',
  mcp_auth_outcome_unknown: 'トークン交換の結果を確認できませんでした。状態を再確認してください。',
  mcp_interrupted: '処理が中断されました。',
  mcp_public_available: 'このサーバーは認証なしで使えます。認証せずに接続してください。',
  mcp_proposal_expired: 'ツールの提案の期限が切れました。もう一度エージェントに依頼してください。',
  mcp_proposal_changed:
    'ツールの提案の内容が変わりました。もう一度エージェントに依頼してください。',
  mcp_intent_expired: '登録の手続きの期限が切れました。もう一度エージェントに依頼してください。',
  mcp_operator_input_required: 'この操作は、あなたが直接依頼したときだけ実行できます。',
  mcp_retry_requires_new_operator_input:
    '前回の結果が分からないため、自動では再実行しません。サービス側の状態を確認してから、もう一度依頼してください。',
  mcp_value_invalid: 'ツールに渡す内容か、ツールの応答の形式が正しくありません。',
  mcp_request_invalid: 'MCP サーバーへのリクエストを作成できませんでした。',
  mcp_request_limit: 'MCP サーバーに送る内容が大きすぎます。',
}

/** Translate a coded `mcp_*` error reason into plain Japanese operator guidance. */
export function mcpFailureWords(reason: string): string {
  const code = /^(mcp_[a-z_]+)(?::|$)/.exec(reason.trim())?.[1]
  if (code && MCP_ERROR_WORDS[code]) return MCP_ERROR_WORDS[code]
  return formatFailureReason(reason)
}

const TOOL_LABELS = new Map(
  Object.entries({
    current_time: '現在時刻の確認',
    web_fetch: 'ウェブページの取得',
    web_search: 'ウェブ検索',
    execute_code: 'コードの実行',
    discover_agents: 'エージェントの検索',
    create_agent: 'エージェントの作成',
    contact_agent: 'エージェントへの依頼',
    list_contacts: '依頼一覧の確認',
    contact_result: '返信の確認',
    contact_status: '依頼状況の確認',
    inspect_agent: 'エージェント情報の確認',
    read_agent_transcript: '会話の確認',
    update_agent_config: 'エージェントの設定変更',
    write_agent_skill: 'スキルの保存',
    manage_agent_schedule: 'エージェントの予約管理',
    delete_agent: 'エージェントの削除',
    create_artifact: 'ファイルの作成',
    start_work: '作業の開始',
    read_artifact: 'ファイルの読み込み',
    list_artifacts: 'ファイル一覧の確認',
    delete_artifact: 'ファイルの削除',
    schedule_task: 'タスクの予約',
    list_scheduled_tasks: '予約一覧の確認',
    update_scheduled_task: '予約の変更',
    cancel_scheduled_task: '予約の取り消し',
    remember: '記憶の保存',
    memory_search: '記憶の検索',
    memory_list: '記憶の確認',
    memory_job_status: '記憶の整理状況の確認',
    task_read: '作業の進捗確認',
    task_write: '作業の進捗更新',
    history_search: '履歴の検索',
    list_skills: 'スキル一覧の確認',
    skill_read: 'スキルの確認',
    send_outbox: '通知の送信',
    approval_status: '承認状況の確認',
    list_approvals: '承認一覧の確認',
    get_usage: '使用量の確認',
    runtime_info: '稼働状況の確認',
    mcp_registration: '外部連携の登録',
    discover_workspaces: 'ワークスペースの検索',
    workspace_overview: 'ワークスペースの内容の確認',
    workspace_status: 'ワークスペースの状況の確認',
    propose_handoff: 'ワークスペースへの提案',
    confirm_handoff: '提案の確定',
    list_handoffs: '提案の確認',
  }),
)

const MCP_MODEL_NAME = /^mcp_[a-f0-9]{20}_[a-f0-9]{20}$/u

export type McpToolDisplayMap = Readonly<Record<string, { serverName: string; remoteName: string }>>

function singleLine(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\s]+/gu, ' ')
    .trim()
}

export function formatToolDisplayName(name: string, mcpTools?: McpToolDisplayMap): string {
  const mapped = mcpTools?.[name]
  if (mapped) return `${singleLine(mapped.serverName)} / ${singleLine(mapped.remoteName)}`
  if (MCP_MODEL_NAME.test(name)) return 'MCP ツール'
  return TOOL_LABELS.get(name) ?? name
}

export function isBuiltinTool(name: string): boolean {
  return TOOL_LABELS.has(name)
}

export function formatToolActivity(name: string, mcpTools?: McpToolDisplayMap): string {
  const label = formatToolDisplayName(name, mcpTools)
  return TOOL_LABELS.has(name) ? `${label}中` : `${label} を実行中`
}

const MCP_TOOL_REJECTION_WORDS: Record<string, string> = {
  unsupported_definition: '非対応の定義',
}

export function formatMcpRejection(rejection: string): string {
  return MCP_TOOL_REJECTION_WORDS[rejection] ?? '非対応'
}
