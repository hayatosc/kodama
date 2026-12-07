/**
 * How an admin command reports back: a toast when it succeeds, and one with the server's reason
 * when it does not.
 *
 * @module
 */

import { reasonOf } from '#shared/lib/failure.js'
import { toast } from '#shared/ui/toast/index.js'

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
