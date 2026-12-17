/**
 * How an admin command reports back: a toast when it succeeds, and one with the server's reason
 * when it does not. A refused command did nothing; a command whose answer was lost may have.
 *
 * @module
 */

import { isRefused, reasonOf } from '#shared/lib/failure.js'
import { mcpFailureWords } from '#shared/lib/mcp.js'
import { toast } from '#shared/ui/toast/index.js'
import type { ConfigWriteResult, CredentialMetadata } from '@kodama/agents/protocol'

/** How a command ended: done, refused by the server, or with its outcome unknown. */
export type Outcome = 'done' | 'refused' | 'unknown'

/** The outcome a failed command leaves. */
function outcomeOf(failure: unknown): Exclude<Outcome, 'done'> {
  return isRefused(failure) ? 'refused' : 'unknown'
}

/** Toast a failed command, by whether it was refused or its outcome is unknown. */
export function toastFailure(
  titles: { refused: string; unknown: string },
  failure: unknown,
): Exclude<Outcome, 'done'> {
  const outcome = outcomeOf(failure)
  toast(titles[outcome], { description: reasonOf(failure), variant: 'destructive' })
  return outcome
}

/** Toast a failed MCP command with operator-readable Japanese wording. */
export function toastMcpFailure(
  titles: { refused: string; unknown: string },
  failure: unknown,
): Exclude<Outcome, 'done'> {
  const outcome = outcomeOf(failure)
  toast(titles[outcome], {
    description: mcpFailureWords(reasonOf(failure)),
    variant: 'destructive',
  })
  return outcome
}

/**
 * Run a command and toast its outcome.
 *
 * @returns The command's result, or `undefined` when it failed.
 */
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

/** Write a configuration version and toast whether it was stored and applied. */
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

/** A replay returns the original credential's current metadata, not a new installation. */
export function reportRegistration(receipt: CredentialMetadata, activeTitle: string): void {
  if (receipt.status === 'revoked')
    toast('以前に登録しましたが、すでに置き換えられたか失効しています')
  else if (receipt.status === 'needs_reauth') toast('登録済みですが、再ログインが必要です')
  else toast(activeTitle, { variant: 'success', duration: 4000 })
}

/** A different provider credential needs its own review; the submitted change did not commit. */
export function reportCredentialChanged(): void {
  toast('認証情報が変わったため登録しませんでした', {
    description: '現在の認証情報を確認してから、もう一度お試しください。',
    variant: 'destructive',
  })
}
