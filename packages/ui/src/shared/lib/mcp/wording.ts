import { formatFailureReason } from '#shared/api/failure.js'
import type { McpCallbackOutcome } from './oauth.js'
import type {
  McpDiscoveryOutcome,
  McpOAuthTransaction,
  McpServerCredential,
  McpSyncOutcome,
} from './schemas.js'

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
  mcp_discovery_required: '有効化する前にツール一覧を取得して検閲を完了してください。',
  mcp_auth_required: '認証が必要です。OAuth で接続するか Bearer トークンを登録してください。',
  mcp_scope_required: 'サーバーが必要とする権限（スコープ）が不足しています。再認可してください。',
  mcp_reauth_required: '認証情報の有効期限切れまたは交換失敗のため、再認可が必要です。',
  mcp_auth_discovery_failed:
    'MCP サーバーまたは認可サーバーの OAuth メタデータを取得できませんでした。',
  mcp_resource_mismatch:
    'サーバーの認証メタデータに含まれるリソース URL がサーバー URL と一致しません。',
  mcp_issuer_selection_required:
    '認可サーバー（Issuer）を特定できません。詳細設定で Issuer URL を明示してください。',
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
}

/** Translate a coded `mcp_*` error reason into plain Japanese operator guidance. */
export function mcpFailureWords(reason: string): string {
  const code = /^(mcp_[a-z_]+)(?::|$)/.exec(reason.trim())?.[1]
  if (code && MCP_ERROR_WORDS[code]) return MCP_ERROR_WORDS[code]
  return formatFailureReason(reason)
}
