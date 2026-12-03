/**
 * What stands between the operator pressing send and `sendInput`: the settings edits still waiting
 * or in flight, which the message must not overtake, and the request ID that lets a retry of a
 * message whose acceptance is unknown be recognized as the same message.
 *
 * @module
 */

/** Saves of the details pane's edits: at most one waiting for the operator to pause, and those sent. */
export function createSaveQueue() {
  let waiting: { timer: ReturnType<typeof setTimeout>; run: () => void } | undefined
  const running = new Set<Promise<boolean>>()

  function start(save: () => Promise<boolean>): void {
    const done = save().catch(() => false)
    running.add(done)
    void done.then(() => running.delete(done))
  }

  function flush(): void {
    const entry = waiting
    if (!entry) return
    waiting = undefined
    clearTimeout(entry.timer)
    entry.run()
  }

  return {
    /**
     * Runs `save` after `delayMs` unless another edit replaces it first.
     *
     * @returns Withdraws the save if it has not started.
     */
    schedule(save: () => Promise<boolean>, delayMs: number): () => void {
      clearTimeout(waiting?.timer)
      const entry = {
        timer: setTimeout(() => {
          if (waiting === entry) waiting = undefined
          start(save)
        }, delayMs),
        run: () => start(save),
      }
      waiting = entry
      return () => {
        clearTimeout(entry.timer)
        if (waiting === entry) waiting = undefined
      }
    },
    /** Starts the waiting save now. */
    flush,
    /**
     * Starts the waiting save and waits for every save in flight, including any edit saved
     * meanwhile.
     *
     * @returns Whether all of them were saved.
     */
    async settle(): Promise<boolean> {
      let saved = true
      while (true) {
        flush()
        if (running.size === 0) return saved
        const results = await Promise.all(running)
        if (results.includes(false)) saved = false
      }
    },
  }
}

/** One message as `sendInput` takes it. */
export type Outgoing = {
  agentId: string
  content: string
  whenBusy: 'steer' | 'followUp'
  requestId: string
}

/** How a send ended. */
export type SendOutcome =
  | { status: 'accepted'; submissionId: number }
  /** A settings save it waited for failed, so the message was not sent. */
  | { status: 'unsaved' }
  | { status: 'failed'; error: unknown }

/**
 * Sends the operator's messages after the settings they were typed against are saved.
 *
 * @param settle - Waits for the pending settings saves; false when one failed.
 * @param submit - Sends one message.
 */
export function createOutbox(
  settle: () => Promise<boolean>,
  submit: (message: Outgoing) => Promise<{ submissionId: number }>,
  newId: () => string = () => crypto.randomUUID(),
) {
  /** The last message whose send failed: its acceptance is unknown until it is sent again. */
  let unsettled: Pick<Outgoing, 'agentId' | 'content' | 'requestId'> | undefined

  return {
    async send(
      agentId: string,
      content: string,
      whenBusy: Outgoing['whenBusy'],
    ): Promise<SendOutcome> {
      if (!(await settle())) return { status: 'unsaved' }
      const requestId =
        unsettled?.agentId === agentId && unsettled.content === content
          ? unsettled.requestId
          : newId()
      unsettled = { agentId, content, requestId }
      try {
        const accepted = await submit({ agentId, content, whenBusy, requestId })
        if (unsettled?.requestId === requestId) unsettled = undefined
        return { status: 'accepted', submissionId: accepted.submissionId }
      } catch (error) {
        return { status: 'failed', error }
      }
    },
  }
}
