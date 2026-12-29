import { isRecord } from './record.ts'

function textPhase(part: unknown): string | undefined {
  if (!isRecord(part) || part.type !== 'text' || typeof part.textSignature !== 'string') return
  if (!part.textSignature.startsWith('{')) return
  try {
    const signature: unknown = JSON.parse(part.textSignature)
    if (isRecord(signature) && typeof signature.phase === 'string') return signature.phase
  } catch {
    return
  }
}

export function isInterimText(part: unknown): boolean {
  return textPhase(part) === 'commentary'
}

/** Some models say the same thing twice: a remark while working, then the final answer. */
export function withoutInterimText<T>(content: readonly T[]): readonly T[] {
  return content.some((part) => textPhase(part) === 'final_answer')
    ? content.filter((part) => !isInterimText(part))
    : content
}
