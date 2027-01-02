import type { ReviewComment } from '../../protocol.ts'

export const maxSuggestionLength = 1000

export function isReviewSuggestion(side: ReviewComment['side'], value: unknown): value is string {
  return (
    side === 'RIGHT' &&
    typeof value === 'string' &&
    value.length <= maxSuggestionLength &&
    value.trim() !== '' &&
    !/[\0\r\n\u2028\u2029]|```|~~~/.test(value)
  )
}
