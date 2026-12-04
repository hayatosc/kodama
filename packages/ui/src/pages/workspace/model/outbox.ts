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
 * Settings an edit was typed on top of: a version read from the agent or stored by a save, and the
 * edit chain it belongs to. A chain starts each time settings are read into the pane and continues
 * through the saves of the edits typed on it.
 */
export type SettingsBase<Edit> = { chain: number; version: number; edit: Edit }

/**
 * The bases of the details pane's edits, so a save builds on the version its edit was typed on, or
 * on what the saves before it in the same chain stored, and never on a version stored elsewhere
 * since.
 *
 * @param same - Whether two edits ask for the same settings.
 */
export function createSettingsBases<Edit>(same: (a: Edit, b: Edit) => boolean) {
  let chains = 0
  const stored = new Map<string, number>()
  const successors = new Map<string, SettingsBase<Edit>>()
  const key = (base: SettingsBase<Edit>) => `${base.chain}:${base.version}`
  return {
    /**
     * Starts a chain on settings read from the agent.
     *
     * @returns `undefined` when the read is older than a version stored here, which a read of the
     *   agent again replaces.
     */
    loaded(agentId: string, version: number, edit: Edit): SettingsBase<Edit> | undefined {
      if (version < (stored.get(agentId) ?? 0)) return undefined
      chains += 1
      return { chain: chains, version, edit }
    },
    /**
     * Stores `edit`, typed on `base`, on top of what the saves before it in the chain stored.
     *
     * @param write - Stores the edit, failing when the agent has moved past `from.version`.
     * @returns The stored result and the base it starts, or `undefined` when the edit asks for
     *   what is stored already.
     */
    async save<Stored extends { version: number }>(
      agentId: string,
      base: SettingsBase<Edit>,
      edit: Edit,
      write: (from: SettingsBase<Edit>) => Promise<Stored>,
    ): Promise<{ stored: Stored; base: SettingsBase<Edit> } | undefined> {
      let from = base
      for (let next = successors.get(key(from)); next; next = successors.get(key(from))) from = next
      if (same(edit, from.edit)) return undefined
      const result = await write(from)
      const after = { chain: from.chain, version: result.version, edit }
      successors.set(key(from), after)
      stored.set(agentId, Math.max(stored.get(agentId) ?? 0, result.version))
      return { stored: result, base: after }
    },
  }
}

/**
 * Whether the pane still shows the settings a failed save was built on, which are then no longer
 * known to be the agent's.
 */
export function shows<Edit>(
  shown: SettingsBase<Edit> | undefined,
  from: SettingsBase<Edit>,
): boolean {
  return shown?.chain === from.chain && shown.version === from.version
}

/** The settings versions of one agent as the registry shows them. */
export type AppliedState = { desiredVersion: number; appliedVersion: number }

/**
 * Whether an agent runs on every settings version stored for it, waiting a bounded time for one it
 * has not taken up yet: a version stored while the agent is busy is applied once it is idle.
 *
 * @param refresh - Reads the registry again; every check starts with it, since another tab may
 *   have stored a version since the last read.
 * @param versions - The agent's versions in the registry as last read.
 */
export function createApplyGate(
  refresh: () => Promise<void>,
  versions: (agentId: string) => AppliedState | undefined,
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
     * @returns `false` when the agent failed to apply the newest of them, or has not caught up in
     *   time.
     */
    async applied(agentId: string, shown = 0): Promise<boolean> {
      for (let attempt = 0; ; attempt++) {
        if (attempt > 0) await wait(intervalMs)
        const state = await refresh().then(
          () => ({ each: versions(agentId) }),
          () => undefined,
        )
        if (state !== undefined) {
          const applied = state.each?.appliedVersion ?? 0
          const target = Math.max(shown, stored.get(agentId) ?? 0, state.each?.desiredVersion ?? 0)
          const failedAt = failed.get(agentId) ?? 0
          if (applied >= target) {
            if (failedAt <= applied) failed.delete(agentId)
            return true
          }
          // A newer version pending may still apply where an older one failed.
          if (failedAt >= target) return false
        }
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
