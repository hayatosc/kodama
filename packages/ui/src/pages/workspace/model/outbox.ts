/**
 * What stands between the operator pressing send and `sendInput`: the settings edits still waiting
 * or in flight, which the message must not overtake, and the request ID each send carries, so a
 * retry of a send whose acceptance is unknown is recognized as that same send.
 *
 * @module
 */

/**
 * How a settings save ended: stored and taken up by the agent, not stored, or stored while the
 * agent failed to apply it.
 */
export type SaveResult = 'saved' | 'unsaved' | 'unapplied'

/**
 * Saves of the details pane's edits: at most one waiting for the operator to pause, and those
 * started, which run one at a time in the order they started, so each builds on the version the
 * one before it stored.
 */
export function createSaveQueue() {
  let waiting: { timer: ReturnType<typeof setTimeout>; run: () => void } | undefined
  let tail: Promise<SaveResult> = Promise.resolve('saved')
  const running = new Set<Promise<SaveResult>>()

  function start(save: () => Promise<SaveResult>): void {
    const done = tail.then(save).catch((): SaveResult => 'unsaved')
    tail = done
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
     * Runs `save` after `delayMs` unless another edit replaces it first, and after every save
     * started before it.
     *
     * @returns Withdraws the save if it has not started.
     */
    schedule(save: () => Promise<SaveResult>, delayMs: number): () => void {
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
     * @returns `saved` when all of them were, otherwise the first way one fell short.
     */
    async settle(): Promise<SaveResult> {
      let result: SaveResult = 'saved'
      while (true) {
        flush()
        if (running.size === 0) return result
        for (const each of await Promise.all(running))
          if (result === 'saved' && each !== 'saved') result = each
      }
    },
  }
}

/**
 * The versions of each agent that were saved but that the agent failed to apply, until the
 * registry shows them applied.
 *
 * @param appliedVersion - Reads the version the agent has applied now.
 */
export function createApplyWatch(appliedVersion: (agentId: string) => Promise<number | undefined>) {
  const unapplied = new Map<string, number>()
  return {
    /** Records the outcome of saving `version` of the agent's settings. */
    saved(agentId: string, version: number, applied: boolean): void {
      const waiting = unapplied.get(agentId)
      if (applied) {
        if (waiting !== undefined && waiting <= version) unapplied.delete(agentId)
      } else unapplied.set(agentId, Math.max(waiting ?? 0, version))
    },
    /** Whether every saved version of the agent's settings is applied, read again if one was not. */
    async applied(agentId: string): Promise<boolean> {
      const waiting = unapplied.get(agentId)
      if (waiting === undefined) return true
      if (((await appliedVersion(agentId)) ?? 0) < waiting) return false
      if (unapplied.get(agentId) === waiting) unapplied.delete(agentId)
      return true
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
  /** A settings save it waited for failed, or the agent has not applied it; nothing was sent. */
  | { status: 'unsaved' | 'unapplied' }
  /** The send failed, so whether the agent took it is unknown; retry it as the same message. */
  | { status: 'failed'; message: Outgoing; error: unknown }
  /** The same message is being sent already. */
  | { status: 'sending' }

/**
 * Sends the operator's messages after the settings they were typed against are saved and applied.
 * Every message gets its own request ID; only a retry of a failed send reuses it.
 *
 * @param ready - Waits for the agent's settings saves and checks they were applied.
 * @param submit - Sends one message.
 */
export function createOutbox(
  ready: (agentId: string) => Promise<SaveResult>,
  submit: (message: Outgoing) => Promise<{ submissionId: number }>,
  newId: () => string = () => crypto.randomUUID(),
) {
  const sending = new Set<string>()

  async function dispatch(message: Outgoing): Promise<SendOutcome> {
    if (sending.has(message.requestId)) return { status: 'sending' }
    sending.add(message.requestId)
    try {
      const settings = await ready(message.agentId).catch((): SaveResult => 'unsaved')
      if (settings !== 'saved') return { status: settings }
      try {
        const accepted = await submit(message)
        return { status: 'accepted', submissionId: accepted.submissionId }
      } catch (error) {
        return { status: 'failed', message, error }
      }
    } finally {
      sending.delete(message.requestId)
    }
  }

  return {
    /** Sends a new message. */
    send(agentId: string, content: string, whenBusy: Outgoing['whenBusy']): Promise<SendOutcome> {
      return dispatch({ agentId, content, whenBusy, requestId: newId() })
    },
    /** Sends a message whose send failed again, as the same message. */
    retry: dispatch,
  }
}
