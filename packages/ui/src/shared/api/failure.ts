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
  attachment_unavailable: '添付ファイルの保存期限が切れたか、削除されています。',
  not_found: '対象が見つかりません。',
  workspace_members_changed:
    '別の画面でメンバーが変更されました。最新のメンバーを確認してやり直してください。',
  conflict: '別の更新と競合しました。確認してやり直してください。',
  offline: 'ネットワークに接続できませんでした。接続を確認してやり直してください。',
  workspace_no_available_members:
    '返信できるメンバーがいません。メンバーの一時停止を解除するか、メンバーを追加してください。',
  workspace_member_selection_required: '返信するメンバーを選んでください。',
  workspace_member_unavailable:
    'このメンバーは Workspace に参加していないため送信できません。宛先を確認してください。',
  handoff_conflict: '提案の内容が更新されています。最新の内容を確認してやり直してください。',
  handoff_authority_lost: 'メインエージェントが変わったため、この提案は確定できません。',
  handoff_confirmation_required: 'この提案はカードから確定してください。',
  handoff_destination_required: '続けるワークスペースを選択してください。',
  handoff_destination_unavailable:
    'このワークスペースには送信できません。アーカイブされていないか、返信できるメンバーがいるかを確認してください。',
  handoff_ineligible_recipient: '担当にできないエージェントが含まれています。',
  handoff_too_many_members: '担当エージェントが多すぎます。人数を減らしてください。',
  workspace_member_mentioned_only:
    'このメンバーは「指名時のみ」に設定されています。メッセージで指名して送り直してください。',
  agent_unavailable:
    'このエージェントは現在返信できない状態です。メンバーの状態を確認してください。',
}

const INTERNAL_CODE_PATTERN = /^[a-z][a-z0-9_.-]*(?::\s*.*)?$/
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const JAPANESE_CHAR_PATTERN = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u
const FALLBACK_FAILURE_MESSAGE = '時間をおいてもう一度お試しください。'

const PROSE_FAILURE_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^slug is taken(?::|$)/i, 'このスラッグはすでに使われています'],
  [/^Unknown agent(?::|$)/i, 'エージェントが見つかりません。'],
  [
    /^Unknown workspace message(?::|$)/i,
    '返信先のメッセージが見つかりません。返信先を解除してやり直してください。',
  ],
  [/^Unknown credential(?::|$)/i, '認証情報が見つかりません。'],
  [/^Unknown server(?::|$)/i, 'MCP サーバーが見つかりません。'],
]

export function reasonOf(failure: unknown): string {
  const body =
    typeof failure === 'object' && failure !== null && 'body' in failure ? failure.body : failure
  if (typeof body === 'object' && body !== null && 'message' in body) return String(body.message)
  return String(failure)
}

export function formatFailureReason(failure: unknown): string {
  const raw = reasonOf(failure).trim()
  if (raw === '') return FALLBACK_FAILURE_MESSAGE
  for (const [pattern, message] of PROSE_FAILURE_RULES) {
    if (pattern.test(raw)) return message
  }
  const code = /^([a-z][a-z0-9_]*)(?::|$)/.exec(raw)?.[1]
  if (code && FAILURE_CODE_WORDS[code]) return FAILURE_CODE_WORDS[code]
  if (/agents Worker/i.test(raw)) {
    return FAILURE_CODE_WORDS['service_unavailable'] ?? FALLBACK_FAILURE_MESSAGE
  }
  if (/^(?:Failed to fetch|Load failed|NetworkError)/i.test(raw)) {
    return FAILURE_CODE_WORDS['offline'] ?? FALLBACK_FAILURE_MESSAGE
  }
  if (
    INTERNAL_CODE_PATTERN.test(raw) ||
    UUID_PATTERN.test(raw) ||
    !JAPANESE_CHAR_PATTERN.test(raw)
  ) {
    return FALLBACK_FAILURE_MESSAGE
  }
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
