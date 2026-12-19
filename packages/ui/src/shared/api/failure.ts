const FAILURE_CODE_WORDS: Record<string, string> = {
  agent_not_found: 'エージェントが見つかりません。',
  version_conflict: '別の更新と競合しました。画面を読み込み直してやり直してください。',
  credential_changed: '認証情報が更新されたため反映できませんでした。確認してやり直してください。',
  credential_in_use: '使用中の認証情報のため操作できませんでした。',
  credential_not_found: '認証情報が見つかりません。',
  credential_unavailable: '認証情報を利用できませんでした。',
  invalid_request: '入力内容を確認してやり直してください。',
  invalid_slug: 'スラッグの形式が正しくありません。',
  forbidden: 'この操作を行う権限がありません。',
  unauthorized: '認証が必要です。ログインし直してください。',
  rate_limited: 'リクエストが集中しています。しばらく待ってからやり直してください。',
  timeout: '処理がタイムアウトしました。時間をおいてやり直してください。',
  service_unavailable: 'サービスに接続できませんでした。時間をおいてやり直してください。',
  internal_error: 'サーバー側でエラーが発生しました。時間をおいてやり直してください。',
  not_found: '対象が見つかりません。',
  conflict: '別の更新と競合しました。確認してやり直してください。',
  offline: 'ネットワークに接続できませんでした。接続を確認してやり直してください。',
}

const INTERNAL_CODE_PATTERN = /^[a-z][a-z0-9_.-]*(?::\s*.*)?$/
const FALLBACK_FAILURE_MESSAGE = '時間をおいてもう一度お試しください。'

export function reasonOf(failure: unknown): string {
  const body =
    typeof failure === 'object' && failure !== null && 'body' in failure ? failure.body : failure
  if (typeof body === 'object' && body !== null && 'message' in body) return String(body.message)
  return String(failure)
}

export function formatFailureReason(failure: unknown): string {
  const raw = reasonOf(failure).trim()
  if (raw === '') return FALLBACK_FAILURE_MESSAGE
  const code = /^([a-z][a-z0-9_]*)(?::|$)/.exec(raw)?.[1]
  if (code && FAILURE_CODE_WORDS[code]) return FAILURE_CODE_WORDS[code]
  if (/agents Worker/i.test(raw)) {
    return FAILURE_CODE_WORDS['service_unavailable'] ?? FALLBACK_FAILURE_MESSAGE
  }
  if (/^(?:Failed to fetch|Load failed|NetworkError)/i.test(raw)) {
    return FAILURE_CODE_WORDS['offline'] ?? FALLBACK_FAILURE_MESSAGE
  }
  if (INTERNAL_CODE_PATTERN.test(raw)) return FALLBACK_FAILURE_MESSAGE
  return raw
}

export function isServiceRefusal(failure: unknown): boolean {
  return (
    failure instanceof TypeError ||
    (failure instanceof Error &&
      /^[a-z][a-z_]*(?::|$)/.test(failure.message) &&
      !/^mcp_(?:auth_)?outcome_unknown(?::|$)/.test(failure.message))
  )
}

export function isRefused(failure: unknown): boolean {
  return (
    typeof failure === 'object' &&
    failure !== null &&
    'status' in failure &&
    typeof failure.status === 'number' &&
    failure.status >= 400 &&
    failure.status < 500
  )
}
