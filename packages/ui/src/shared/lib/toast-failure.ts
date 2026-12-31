import { formatFailureReason, isRefused } from '#shared/api/failure.js'
import { toast } from '#shared/ui/toast/index.js'

/** Says that a command failed, or that its outcome is unknown when no refusal came back. */
export function toastFailure(
  titles: { refused: string; unknown: string },
  failure: unknown,
): 'refused' | 'unknown' {
  const outcome = isRefused(failure) ? 'refused' : 'unknown'
  toast(titles[outcome], { description: formatFailureReason(failure), variant: 'destructive' })
  return outcome
}
