import type { DraftFile } from '#features/compose-message/index.js'
import type { AttachmentRef } from '@kodama/agents/events'
import type { HandoffRewrite } from '@kodama/agents/protocol'

export type SaveResult = 'saved' | 'unsaved' | 'unapplied'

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
    flush,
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

export type AppliedState = { desiredVersion: number; appliedVersion: number }

export function createApplyGate(
  readVersions: (agentId: string) => Promise<AppliedState>,
  {
    attempts = 10,
    intervalMs = 1_000,
    wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
  }: { attempts?: number; intervalMs?: number; wait?: (ms: number) => Promise<void> } = {},
) {
  const stored = new Map<string, number>()
  const failed = new Map<string, number>()
  return {
    saved(agentId: string, version: number, applyFailed: boolean): void {
      stored.set(agentId, Math.max(stored.get(agentId) ?? 0, version))
      if (applyFailed) failed.set(agentId, Math.max(failed.get(agentId) ?? 0, version))
    },
    async applied(
      agentId: string,
      shown: number,
      known?: AppliedState,
    ): Promise<number | 'stale' | 'unapplied'> {
      const target = Math.max(shown, stored.get(agentId) ?? 0)
      if (known?.appliedVersion === target && known.desiredVersion === target) return target
      for (let attempt = 0; ; attempt++) {
        if (attempt > 0) await wait(intervalMs)
        const state = await readVersions(agentId).catch(() => undefined)
        if (state) {
          const applied = state.appliedVersion
          if (state.desiredVersion > target || applied > target) return 'stale'
          const failedAt = failed.get(agentId) ?? 0
          if (applied === target) {
            if (failedAt <= applied) failed.delete(agentId)
            return applied
          }
          if (failedAt >= target) return 'unapplied'
        }
        if (attempt >= attempts) return 'unapplied'
      }
    },
  }
}

export type Outgoing = {
  handoffRewrite?: HandoffRewrite
  agentId: string
  attachments?: DraftFile[]
  content: string
  whenBusy: 'steer' | 'followUp'
  requestId: string
}

type SendOutcome =
  | { status: 'accepted'; submissionId: number }
  | { status: 'unsaved' | 'unapplied' | 'stale' }
  | { status: 'failed'; message: Outgoing; error: unknown }
  | { status: 'stopped' }
  | { status: 'sending' }

export function createOutbox(
  ready: (agentId: string) => Promise<number | 'unsaved' | 'unapplied' | 'stale'>,
  submit: (
    message: Omit<Outgoing, 'attachments'> & {
      expectedVersion: number
      attachments?: AttachmentRef[]
    },
  ) => Promise<{ submissionId: number } | 'stale'>,
  newId: () => string = () => crypto.randomUUID(),
  prepare?: (message: Outgoing, signal: AbortSignal) => Promise<AttachmentRef[]>,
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
    const previous = lastSend.get(agentId)
    const done = Promise.withResolvers<void>()
    lastSend.set(agentId, done.promise)
    const withdrawn = Promise.withResolvers<'stopped'>()
    const controller = new AbortController()
    sending.set(requestId, {
      agentId,
      withdraw() {
        controller.abort()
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
      if (controller.signal.aborted) return { status: 'stopped' }
      if (typeof settings !== 'number') return { status: settings }
      try {
        const { attachments, ...input } = message
        let uploaded: AttachmentRef[] | undefined
        if (attachments?.length) {
          if (!prepare) throw new Error('Missing attachment preparation')
          const result = await Promise.race([
            withdrawn.promise,
            prepare(message, controller.signal),
          ])
          if (result === 'stopped' || controller.signal.aborted) return { status: 'stopped' }
          uploaded = result
        }
        const admission = submit({
          ...input,
          expectedVersion: settings,
          ...(uploaded && { attachments: uploaded }),
        })
        sending.set(requestId, { agentId, admission })
        const accepted = await admission
        return accepted === 'stale'
          ? { status: 'stale' }
          : { status: 'accepted', submissionId: accepted.submissionId }
      } catch (error) {
        if (controller.signal.aborted) return { status: 'stopped' }
        return { status: 'failed', message, error }
      }
    } finally {
      sending.delete(requestId)
      done.resolve()
      if (lastSend.get(agentId) === done.promise) lastSend.delete(agentId)
    }
  }

  return {
    send(
      agentId: string,
      content: string,
      whenBusy: Outgoing['whenBusy'],
      requestId: string = newId(),
      attachments?: DraftFile[],
      handoffRewrite?: HandoffRewrite,
    ): Promise<SendOutcome> {
      return dispatch({
        agentId,
        content,
        whenBusy,
        requestId,
        attachments,
        ...(handoffRewrite && { handoffRewrite }),
      })
    },
    retry: dispatch,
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
