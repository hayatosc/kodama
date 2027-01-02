interface WorkspaceTurnTarget {
  workspaceTurnDelta(
    turnId: string,
    update: { delta: string; offset: number; text: string },
  ): Promise<unknown>
  workspaceTurnReset(turnId: string): Promise<unknown>
}

export async function streamWorkspaceReply<T>(
  workspace: WorkspaceTurnTarget,
  turnId: string,
  signal: AbortSignal,
  run: (onDelta: (delta: string) => Promise<void>, onReset: () => Promise<void>) => Promise<T>,
): Promise<T> {
  let pending = ''
  let sentText = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let flushing: Promise<void> = Promise.resolve()
  let generation = 0
  let closed = false
  const scheduleFlush = (): void => {
    if (closed || timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      void flush()
    }, 40)
  }
  const flush = (): Promise<void> => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    const flushGeneration = generation
    flushing = flushing.then(async () => {
      if (flushGeneration !== generation || pending.length === 0) return
      const chunk = pending
      const offset = sentText.length
      const nextText = sentText + chunk
      pending = ''
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await workspace.workspaceTurnDelta(turnId, {
            delta: chunk,
            offset,
            text: nextText,
          })
          if (flushGeneration === generation) sentText = nextText
          return
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
      }
      if (closed || flushGeneration !== generation) return
      pending = chunk + pending
      scheduleFlush()
    })
    return flushing
  }
  const onDelta = async (delta: string): Promise<void> => {
    if (signal.aborted || delta.length === 0) return
    pending += delta
    if (sentText.length === 0 || pending.length >= 256) {
      await flush()
      return
    }
    scheduleFlush()
  }
  const onReset = async (): Promise<void> => {
    generation += 1
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    pending = ''
    await flushing
    sentText = ''
    await workspace.workspaceTurnReset(turnId)
  }
  try {
    const response = await run(onDelta, onReset)
    if (!signal.aborted) await flush()
    return response
  } finally {
    closed = true
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    if (signal.aborted) pending = ''
    await flushing
  }
}
