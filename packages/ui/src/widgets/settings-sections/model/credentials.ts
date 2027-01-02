import { formatFailureReason } from '#shared/api/failure.js'
import type { CredentialMetadata } from '@kodama/agents/protocol'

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
  if (category === undefined) return formatFailureReason(reason)
  if (category.startsWith('token_rejected_'))
    return 'ChatGPT にコードが拒否されました。最初からやり直してください'
  return (
    LOGIN_FAILURE_WORDS[category] ?? 'ログインを完了できませんでした。最初からやり直してください'
  )
}
