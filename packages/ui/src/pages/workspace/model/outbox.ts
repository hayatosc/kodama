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
 * The version each agent's settings were last loaded or stored at, so a save queued for one agent
 * builds on that agent's version even when the pane shows another agent by the time it starts.
 *
 * @param same - Whether two edits ask for the same settings.
 */
export function createSettingsBases<Edit>(same: (a: Edit, b: Edit) => boolean) {
  const bases = new Map<string, { version: number; edit: Edit }>()
  return {
    /** Records settings read from the agent, unless a newer version was stored here already. */
    loaded(agentId: string, version: number, edit: Edit): void {
      const known = bases.get(agentId)
      if (known === undefined || known.version <= version) bases.set(agentId, { version, edit })
    },
    /**
     * Stores `edit` on top of the agent's last known version.
     *
     * @param write - Stores the edit, failing when the agent has moved past `expectedVersion`.
     * @returns The stored result, or `undefined` when the edit asks for what is stored already.
     * @throws When `write` fails; the agent's version is then unknown until it is loaded again.
     */
    async save<Stored extends { version: number }>(
      agentId: string,
      edit: Edit,
      write: (expectedVersion: number) => Promise<Stored>,
    ): Promise<Stored | undefined> {
      const base = bases.get(agentId)
      if (base === undefined) throw new Error('the settings were not loaded')
      if (same(edit, base.edit)) return undefined
      try {
        const stored = await write(base.version)
        bases.set(agentId, { version: stored.version, edit })
        return stored
      } catch (error) {
        if (bases.get(agentId) === base) bases.delete(agentId)
        throw error
      }
    },
  }
}

/** The settings versions of one agent as the registry shows them. */
export type AppliedState = { desiredVersion: number; appliedVersion: number }

/**
 * Whether an agent runs on every settings version stored for it, waiting a bounded time for one it
 * has not taken up yet: a version stored while the agent is busy is applied once it is idle.
 *
 * @param read - Reads the agent's versions from the registry, again rather than as cached when
 *   `fresh` is set.
 */
export function createApplyGate(
  read: (agentId: string, fresh: boolean) => Promise<AppliedState | undefined>,
  {
    attempts = 10,
    intervalMs = 1_000,
    wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
  }: { attempts?: number; intervalMs?: number; wait?: (ms: number) => Promise<void> } = {},
) {
  const stored = new Map<string, number>()
  const failed = new Map<string, number>()
  return {
    /** Records that `version` of the agent's settings was stored, and whether applying it failed. */
    saved(agentId: string, version: number, applyFailed: boolean): void {
      stored.set(agentId, Math.max(stored.get(agentId) ?? 0, version))
      if (applyFailed) failed.set(agentId, Math.max(failed.get(agentId) ?? 0, version))
    },
    /**
     * Waits until the agent has applied every version stored for it, including `shown`, the one
     * the pane displays.
     *
     * @returns `false` when the agent failed to apply one, or has not caught up in time.
     */
    async applied(agentId: string, shown = 0): Promise<boolean> {
      for (let attempt = 0; ; attempt++) {
        const fresh = attempt > 0
        if (attempt > 1) await wait(intervalMs)
        const state = await read(agentId, fresh)
        const applied = state?.appliedVersion ?? 0
        const target = Math.max(shown, stored.get(agentId) ?? 0, state?.desiredVersion ?? 0)
        if (applied >= target) {
          if ((failed.get(agentId) ?? 0) <= applied) failed.delete(agentId)
          return true
        }
        if (fresh && (failed.get(agentId) ?? 0) > applied) return false
        if (attempt >= attempts) return false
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
