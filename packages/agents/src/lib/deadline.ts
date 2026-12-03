/** Cancellable deadlines whose timers never keep completed calls alive. @module */

/** Dispose at the end of the operation, including errors and parent cancellation. */
export function deadline(
  milliseconds: number,
  parent?: AbortSignal,
): Disposable & { signal: AbortSignal } {
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(new DOMException('Deadline exceeded', 'TimeoutError')),
    milliseconds,
  )
  return {
    signal: parent ? AbortSignal.any([parent, controller.signal]) : controller.signal,
    [Symbol.dispose]() {
      clearTimeout(timer)
    },
  }
}

/** Whether every promise settled, fulfilled or rejected, within `milliseconds`. */
export async function settledWithin(
  promises: Iterable<Promise<unknown>>,
  milliseconds: number,
): Promise<boolean> {
  using budget = deadline(milliseconds)
  const expired = new Promise<false>((resolve) => {
    budget.signal.addEventListener('abort', () => resolve(false), { once: true })
  })
  return await Promise.race([Promise.allSettled(promises).then(() => true), expired])
}
