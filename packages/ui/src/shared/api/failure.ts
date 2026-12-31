const FAILURE_CODE_WORDS: Record<string, string> = {
  agent_not_found: 'エージェントが見つかりません。',
  agent_unavailable:
    'エージェントが停止中か削除済みのため操作できませんでした。今の状態を確認してください。',
  agent_purging: 'エージェントは削除されました。',
  lifecycle_conflict:
    'エージェントの状態が先に変わったため操作できませんでした。今の状態を確認してください。',
  approval_not_found: 'この承認は見つかりません。すでに処理されたか、期限が切れています。',
  approval_not_pending: 'この承認はすでに処理されています。',
  approval_selection_changed: 'この承認はすでに別の選択で処理されています。',
  version_conflict: '別の更新と競合しました。画面を読み込み直してやり直してください。',
  credential_changed: '認証情報が更新されたため反映できませんでした。確認してやり直してください。',
  credential_conflict:
    '別の登録と競合しました。登録済みの認証情報を確認してからやり直してください。',
  credential_in_use: '使用中の認証情報のため操作できませんでした。',
  credential_not_found: '認証情報が見つかりません。',
  credential_unavailable: '認証情報を利用できませんでした。',
  file_too_large: 'ファイルが大きすぎます。10 MB以内のファイルを選んでください。',
  invalid_request: '入力内容を確認してやり直してください。',
  forbidden: 'この操作を行う権限がありません。',
  unauthorized: '認証が必要です。ログインし直してください。',
  rate_limited: 'リクエストが集中しています。しばらく待ってからやり直してください。',
  no_answer: 'サーバーから応答がありません。もう一度操作しても、二重には実行されません。',
  timeout: '処理がタイムアウトしました。時間をおいてやり直してください。',
  service_unavailable: 'サービスに接続できませんでした。時間をおいてやり直してください。',
  internal_error: 'サーバー側でエラーが発生しました。時間をおいてやり直してください。',
  attachment_unavailable: '添付ファイルの保存期限が切れたか、削除されています。',
  search_model_unknown: '選んだ検索用モデルは利用できません。別のモデルを選んでください。',
  search_model_unsupported: 'このプロバイダーは検索用モデルに対応していません。',
  not_found: '対象が見つかりません。',
  tool_disabled:
    'この機能はオフになっています。使うにはエージェントの詳細の「できること」でオンにしてください。',
  tool_denied:
    'この機能は使用しない設定になっています。使うにはエージェントの詳細の「できること」でオンにしてください。',
  schedule_disabled:
    '予約の機能がオフになっています。エージェントの詳細の「できること」でオンにしてください。',
  contact_disabled:
    'ほかのエージェントへの依頼がオフになっています。エージェントの詳細の「できること」でオンにしてください。',
  peer_tool_restricted: 'ほかのエージェントからの依頼では、この操作を実行できません。',
  schedule_owner_required: '予約の作成や変更は、あなたが直接依頼したときだけ実行できます。',
  schedule_execution_limit:
    'この予約は実行回数の上限に達しました。続けるには予約し直してください。',
  schedule_empty: '指定された条件では、実行する日時がありません。日時を変えて依頼してください。',
  schedule_cron: '繰り返しの指定が正しくありません。日時を言い換えて依頼してください。',
  schedule_date: '日時の指定が正しくありません。日時を言い換えて依頼してください。',
  schedule_start: '開始日時は、今から1年以内の未来を指定してください。',
  schedule_end: '終了日時は、開始日時より後を指定してください。',
  schedule_timezone: 'タイムゾーンの指定が正しくありません。',
  artifact_unavailable: 'ファイルの保存期限が切れたか、削除されています。',
  workspace_file_unavailable:
    '添付したファイルの保存期限が切れたか、削除されています。添付から外してやり直してください。',
  code_input_byte_limit: 'コードに渡すファイルの合計サイズが上限を超えています。',
  code_output_byte_limit: 'コードが作成したファイルの合計サイズが上限を超えています。',
  code_output_file_limit: 'コードが作成したファイルの数が上限を超えています。',
  workspace_turn_interrupted: 'サーバーの再起動で返信が中断されました。',
  workspace_reply_empty: 'モデルの返答が空でした。',
  workspace_tool_loop_exceeded: '調べものが終わらず、返答がまとまりませんでした。',
  workspace_members_changed:
    '別の画面でメンバーが変更されました。最新のメンバーを確認してやり直してください。',
  conflict: '別の更新と競合しました。確認してやり直してください。',
  offline: 'ネットワークに接続できませんでした。接続を確認してやり直してください。',
  workspace_no_available_members:
    '返信できるメンバーがいません。メンバーの一時停止を解除するか、メンバーを追加してください。',
  workspace_member_selection_required: '返信するメンバーを選んでください。',
  workspace_member_unavailable:
    'このメンバーはワークスペースに参加していないため送信できません。宛先を確認してください。',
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
}

const INTERNAL_CODE_PATTERN = /^[a-z][a-z0-9_.-]*(?::\s*.*)?$/
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const JAPANESE_CHAR_PATTERN = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u
const FALLBACK_FAILURE_MESSAGE = '時間をおいてもう一度お試しください。'

function providerStatus(status: string): string {
  return String.raw`(?:API error\s*\(${status}\)|^${status}(?::|\s)|"code"\s*:\s*${status}\b)`
}

const REJECTED_CREDENTIAL = new RegExp(
  `${providerStatus('401')}|\\binvalid_api_key\\b|Incorrect API key provided|API key not valid`,
  'i',
)

const PLAN_LIMIT = /usage_limit_(?:reached|exceeded)|usage limit reached|allowance reached/i
const REFUSED_MODEL = new RegExp(providerStatus('403'), 'i')
const MISSING_MODEL = new RegExp(`${providerStatus('404')}|\\bmodel_not_found\\b`, 'i')

const PROSE_FAILURE_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /insufficient_quota|credit_balance_exhausted|no credits remaining|exceeded your current quota|credit balance is too low|insufficient (?:balance|credits)|out of budget/i,
    'プロバイダーの残高か利用枠が足りません。契約と支払いの状況を確認してください。',
  ],
  [
    new RegExp(providerStatus('402'), 'i'),
    'プロバイダーの残高か利用枠が足りません。契約と支払いの状況を確認してください。',
  ],
  [
    PLAN_LIMIT,
    'プランの利用上限に達しました。上限が戻るまで待つか、別のモデルに切り替えてください。',
  ],
  [
    new RegExp(
      `${providerStatus('413')}|prompt is too long|exceeds the context window|maximum context length|maximum prompt length|input token count.*exceeds|context_length_exceeded`,
      'i',
    ),
    '内容が長すぎて、このモデルでは処理できませんでした。文章や添付を減らしてやり直してください。',
  ],
  [REJECTED_CREDENTIAL, 'プロバイダーの認証に失敗しました。設定の「認証情報」を確認してください。'],
  [REFUSED_MODEL, 'このモデルを利用する権限がありません。モデルと認証情報を確認してください。'],
  [MISSING_MODEL, 'このモデルは見つからないか、提供が終わっています。別のモデルを選んでください。'],
  [
    new RegExp(
      `${providerStatus('429')}|\\brate_limit_(?:error|exceeded)\\b|^Rate limit reached\\b`,
      'i',
    ),
    'プロバイダーの利用上限に達しました。時間をおいてやり直してください。',
  ],
  [
    new RegExp(
      `${providerStatus('5\\d\\d')}|\\boverloaded_error\\b|servers? (?:is|are) currently overloaded|server had an error`,
      'i',
    ),
    'プロバイダーが応答できませんでした。時間をおいてやり直してください。',
  ],
  [
    /^lifecycle_conflict: cannot delete .+: it is the last working agent$/,
    '最後のエージェントは削除できません。先に別のエージェントを作成してください。',
  ],
  [
    /^tool \S+ (?:is denied by the agent's tool policy|requires \S+ access)$/,
    'この機能は使用しない設定になっています。使うにはエージェントの詳細の「できること」でオンにしてください。',
  ],
  [
    /^remember is disabled by the agent's memory policy$/,
    '記憶の保存がオフになっています。エージェントの詳細の「記憶」でオンにしてください。',
  ],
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
  if (code && Object.hasOwn(FAILURE_CODE_WORDS, code) && FAILURE_CODE_WORDS[code])
    return FAILURE_CODE_WORDS[code]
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

/** Whether trying again fails too until the credentials change. */
export function isCredentialFailure(failure: unknown): boolean {
  const raw = reasonOf(failure).trim()
  return REJECTED_CREDENTIAL.test(raw) || /^credential_(?:not_found|unavailable)(?::|$)/.test(raw)
}

/** Whether trying again fails too until another model is chosen or the plan's limit resets. */
export function isModelFailure(failure: unknown): boolean {
  const raw = reasonOf(failure).trim()
  return [PLAN_LIMIT, REFUSED_MODEL, MISSING_MODEL].some((pattern) => pattern.test(raw))
}

/** The first sentence alone, for a failure that is already being retried. */
export function formatFailureCause(failure: unknown): string | undefined {
  const reason = formatFailureReason(failure)
  return reason === FALLBACK_FAILURE_MESSAGE ? undefined : /^[^。]*。?/u.exec(reason)?.[0]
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
