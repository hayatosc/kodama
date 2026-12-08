/**
 * How an admin command reports back: a toast when it succeeds, and one with the server's reason
 * when it does not.
 *
 * @module
 */

import { reasonOf } from '#shared/lib/failure.js'
import { toast } from '#shared/ui/toast/index.js'
import type { ConfigWriteResult, CredentialMetadata } from '@kodama/agents/protocol'

/**
 * Run a command and toast its outcome.
 *
 * @returns The command's result, or `undefined` when it failed.
 */
export async function report<T>(
  titles: { done: string; failed: string },
  action: () => Promise<T>,
  oncommitted?: () => void | Promise<void>,
): Promise<T | undefined> {
  let result: T
  try {
    result = await action()
  } catch (failure) {
    toast(titles.failed, { description: reasonOf(failure), variant: 'destructive' })
    return undefined
  }
  await oncommitted?.()
  toast(titles.done, { variant: 'success', duration: 4000 })
  return result
}

/** A lost acknowledgement is not proof that the version was not stored. */
export async function reportConfigWrite(
  action: () => Promise<ConfigWriteResult>,
  settled: () => Promise<void>,
): Promise<boolean> {
  try {
    const { version, apply } = await action()
    const stored = `バージョン ${version} を保存しました`
    if (apply.state === 'failed' && apply.appliedVersion < version)
      toast(`${stored}が、エージェントに反映できませんでした`, { variant: 'destructive' })
    else if (apply.state === 'pending' && apply.appliedVersion < version)
      toast(`${stored}。エージェントへの反映待ちです`)
    else toast(stored, { variant: 'success', duration: 4000 })
    return true
  } catch (error) {
    toast('設定を保存したか確認できませんでした', {
      description: reasonOf(error),
      variant: 'destructive',
    })
    return false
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
