import { formatFailureReason, isRefused, reasonOf } from '#shared/api/failure.js'
import { mcpFailureWords } from '#shared/lib/mcp.js'
import { toast } from '#shared/ui/toast/index.js'
import type { ConfigWriteResult, CredentialMetadata } from '@kodama/agents/protocol'

export type Outcome = 'done' | 'refused' | 'unknown'

function outcomeOf(failure: unknown): Exclude<Outcome, 'done'> {
  return isRefused(failure) ? 'refused' : 'unknown'
}

export function toastFailure(
  titles: { refused: string; unknown: string },
  failure: unknown,
): Exclude<Outcome, 'done'> {
  const outcome = outcomeOf(failure)
  toast(titles[outcome], { description: formatFailureReason(failure), variant: 'destructive' })
  return outcome
}

export function mcpFailureMessage(titles: { refused: string; unknown: string }, failure: unknown) {
  const outcome = outcomeOf(failure)
  return { outcome, title: titles[outcome], description: mcpFailureWords(reasonOf(failure)) }
}

export function toastMcpFailure(
  titles: { refused: string; unknown: string },
  failure: unknown,
): Exclude<Outcome, 'done'> {
  const { outcome, title, description } = mcpFailureMessage(titles, failure)
  toast(title, { description, variant: 'destructive' })
  return outcome
}

export async function report<T>(
  titles: { done: string; refused: string; unknown: string },
  action: () => Promise<T>,
): Promise<T | undefined> {
  let result: T
  try {
    result = await action()
  } catch (failure) {
    toastFailure(titles, failure)
    return undefined
  }
  toast(titles.done, { variant: 'success', duration: 4000 })
  return result
}

export async function reportConfigWrite(
  action: () => Promise<ConfigWriteResult>,
  settled: () => Promise<void>,
): Promise<Outcome> {
  try {
    const { version, apply } = await action()
    const stored = `バージョン ${version} を保存しました`
    if (apply.state === 'failed' && apply.appliedVersion < version)
      toast(`${stored}が、エージェントに反映できませんでした`, { variant: 'destructive' })
    else if (apply.state === 'pending' && apply.appliedVersion < version)
      toast(`${stored}。エージェントへの反映待ちです`)
    else toast(stored, { variant: 'success', duration: 4000 })
    return 'done'
  } catch (failure) {
    return toastFailure(
      { refused: '設定を保存できませんでした', unknown: '設定を保存できたか分かりません' },
      failure,
    )
  } finally {
    await settled()
  }
}

export function reportRegistration(receipt: CredentialMetadata, activeTitle: string): void {
  if (receipt.status === 'revoked')
    toast('以前に登録しましたが、すでに置き換えられたか失効しています')
  else if (receipt.status === 'needs_reauth') toast('登録済みですが、再ログインが必要です')
  else toast(activeTitle, { variant: 'success', duration: 4000 })
}

export function reportCredentialChanged(): void {
  toast('認証情報が変わったため登録しませんでした', {
    description: '現在の認証情報を確認してから、もう一度お試しください。',
    variant: 'destructive',
  })
}
