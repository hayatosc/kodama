const ANSWER_MS = 20_000
/** For a command that waits for another service, or that reaches every agent. */
export const LONG_ANSWER_MS = 60_000

/**
 * Gives the control back when a command gets no answer. The command may still have run, so use it
 * only where doing the same again has no second effect.
 */
export async function answerWithin<T>(command: Promise<T>, limitMs = ANSWER_MS): Promise<T> {
  const silence = Promise.withResolvers<never>()
  const timer = setTimeout(() => silence.reject(new Error('no_answer')), limitMs)
  try {
    return await Promise.race([command, silence.promise])
  } finally {
    clearTimeout(timer)
  }
}
