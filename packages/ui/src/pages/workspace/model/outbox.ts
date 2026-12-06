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
     * Waits for the settings shown at send time, including any edit saved here while settling.
     * A newer external version needs a fresh operator decision, even when it already applied.
     */
    async applied(agentId: string, shown: number): Promise<number | 'stale' | 'unapplied'> {
      const target = Math.max(shown, stored.get(agentId) ?? 0)
      for (let attempt = 0; ; attempt++) {
        if (attempt > 0) await wait(intervalMs)
        const state = await refresh().then(
          () => ({ each: versions(agentId) }),
          () => undefined,
        )
        if (state?.each) {
          const applied = state.each.appliedVersion
          if (state.each.desiredVersion > target || applied > target) return 'stale'
          const failedAt = failed.get(agentId) ?? 0
          if (applied === target) {
            if (failedAt <= applied) failed.delete(agentId)
            return applied
          }
          // A newer version pending may still apply where an older one failed.
          if (failedAt >= target) return 'unapplied'
        }
        if (attempt >= attempts) return 'unapplied'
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
  | { status: 'unsaved' | 'unapplied' | 'stale' }
  /** The send failed, so whether the agent took it is unknown; retry it as the same message. */
  | { status: 'failed'; message: Outgoing; error: unknown }
  /** Stop withdrew this attempt before admission. */
  | { status: 'stopped' }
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
  ready: (agentId: string) => Promise<number | 'unsaved' | 'unapplied' | 'stale'>,
  submit: (
    message: Outgoing & { expectedVersion: number },
  ) => Promise<{ submissionId: number } | 'stale'>,
  newId: () => string = () => crypto.randomUUID(),
) {
  const sending = new Map<
    string,
    { agentId: string } & ({ withdraw: () => void } | { admission: Promise<unknown> })
  >()
  const lastSend = new Map<string, Promise<void>>()
  const stopping = new Map<string, Promise<void>>()

  async function dispatch(message: Outgoing): Promise<SendOutcome> {
    if (sending.has(message.requestId)) return { status: 'sending' }
    const { agentId, requestId } = message
    // Reserve the admission slot before starting readiness: each edit/version is captured now,
    // but a faster check must not admit a later message ahead of this one.
    const previous = lastSend.get(agentId)
    const done = Promise.withResolvers<void>()
    lastSend.set(agentId, done.promise)
    const withdrawn = Promise.withResolvers<'stopped'>()
    let stopped = false
    sending.set(requestId, {
      agentId,
      withdraw() {
        stopped = true
        withdrawn.resolve('stopped')
      },
    })
    try {
      const settings = await Promise.race([
        withdrawn.promise,
        Promise.all([
          ready(agentId).catch(() => 'unsaved' as const),
          previous,
          stopping.get(agentId)?.catch(() => {}),
        ]).then(([version]) => version),
      ])
      if (stopped) return { status: 'stopped' }
      if (typeof settings !== 'number') return { status: settings }
      try {
        const admission = submit({ ...message, expectedVersion: settings })
        sending.set(requestId, { agentId, admission })
        const accepted = await admission
        return accepted === 'stale'
          ? { status: 'stale' }
          : { status: 'accepted', submissionId: accepted.submissionId }
      } catch (error) {
        return { status: 'failed', message, error }
      }
    } finally {
      sending.delete(requestId)
      done.resolve()
      if (lastSend.get(agentId) === done.promise) lastSend.delete(agentId)
    }
  }

  return {
    /** Sends a new message. */
    send(agentId: string, content: string, whenBusy: Outgoing['whenBusy']): Promise<SendOutcome> {
      return dispatch({ agentId, content, whenBusy, requestId: newId() })
    },
    /** Sends a message whose send failed again, as the same message. */
    retry: dispatch,
    /** Withdraws undispatched work now; orders cancellation between earlier and later admissions. */
    async stop(agentId: string, cancel: (agentId: string) => Promise<void>): Promise<void> {
      const before: Promise<unknown>[] = []
      const previous = stopping.get(agentId)
      if (previous) before.push(previous)
      for (const entry of sending.values()) {
        if (entry.agentId !== agentId) continue
        if ('withdraw' in entry) entry.withdraw()
        else before.push(entry.admission)
      }
      const done = Promise.allSettled(before).then(() => cancel(agentId))
      stopping.set(agentId, done)
      try {
        await done
      } finally {
        if (stopping.get(agentId) === done) stopping.delete(agentId)
      }
    },
  }
}
