/** A single agent's editable settings and compare-and-swap autosaves. @module */
import { createSaveQueue, type SaveResult } from './outbox.js'

type Version<Edit> = { version: number; edit: Edit }

/** Keeps a dirty draft separate from both in-flight writes and externally stored versions. */
export function createSettingsEditor<Edit>(
  initial: Version<Edit>,
  same: (left: Edit, right: Edit) => boolean,
  rebase: (base: Edit, draft: Edit, latest: Edit) => Edit,
  write: (
    version: number,
    edit: Edit,
    requestId: string,
  ) => Promise<{ version: number; result: SaveResult } | 'conflict' | 'rejected'>,
  read: () => Promise<Version<Edit>>,
  failed: (error: unknown) => void,
  delay: number,
) {
  let base = $state.raw(initial)
  let draft = $state.raw(initial.edit)
  let latest = initial
  let conflict = $state(false)
  let retryNeeded = $state(false)
  let writing = false
  let retired = false
  let withdraw: (() => void) | undefined
  let pending: { base: number; edit: Edit; requestId: string } | undefined
  let retries = 0
  let decision = 0
  const queue = createSaveQueue()
  const dirty = () => !same(base.edit, draft)

  function reconcile() {
    if (writing || pending || conflict || latest.version <= base.version) return
    if (dirty() && !same(draft, latest.edit)) {
      conflict = true
      return
    }
    base = latest
    draft = latest.edit
    conflict = retryNeeded = false
  }

  function loaded(value: Version<Edit>) {
    if (value.version > latest.version) latest = value
    reconcile()
  }

  function schedule() {
    if (retired || writing || conflict || retryNeeded || (!pending && !dirty())) return
    withdraw = queue.schedule(save, delay)
  }

  async function save(): Promise<SaveResult> {
    if (retired || conflict || retryNeeded) return 'unsaved'
    if (!pending && !dirty()) return 'saved'
    writing = true
    const attempt = pending ?? { base: base.version, edit: draft, requestId: crypto.randomUUID() }
    pending = attempt
    try {
      const stored = await write(attempt.base, attempt.edit, attempt.requestId)
      pending = undefined
      if (retired) return 'unsaved'
      if (stored === 'conflict') {
        conflict = true
        loaded(await read())
        return 'unsaved'
      }
      if (stored === 'rejected') {
        if (same(draft, attempt.edit) && ++retries > 1) retryNeeded = true
        return 'unsaved'
      }
      base = { version: stored.version, edit: attempt.edit }
      if (latest.version < base.version) latest = base
      retries = 0
      return stored.result
    } catch (error) {
      if (retired) return 'unsaved'
      failed(error)
      // A lost response is not a rejection. Replay the same operation before reconciling reads.
      if (++retries > 1) retryNeeded = true
      return 'unsaved'
    } finally {
      writing = false
      reconcile()
      schedule()
    }
  }

  async function resolve(keep: boolean) {
    if (!conflict) return
    const sequence = ++decision
    if (!keep || latest.version <= base.version) {
      try {
        const current = await read()
        if (decision !== sequence || !conflict) return
        if (current.version > latest.version) latest = current
        if (latest.version <= base.version) return
      } catch (error) {
        failed(error)
        return
      }
    }
    draft = keep ? rebase(base.edit, draft, latest.edit) : latest.edit
    base = latest
    conflict = retryNeeded = false
    retries = 0
    schedule()
  }

  return {
    get draft() {
      return draft
    },
    get base() {
      return base
    },
    get conflict() {
      return conflict
    },
    get retryNeeded() {
      return retryNeeded
    },
    get unsaved() {
      return writing || Boolean(pending) || conflict || dirty()
    },
    loaded,
    retire() {
      retired = true
      decision++
      withdraw?.()
    },
    change(edit: Edit) {
      decision++
      draft = edit
      retries = 0
      retryNeeded = false
      reconcile()
      schedule()
    },
    resolve,
    retry() {
      retries = 0
      retryNeeded = false
      schedule()
    },
    flush: queue.flush,
    async settle(): Promise<SaveResult> {
      const outcome = await queue.settle()
      return pending || conflict || dirty() ? 'unsaved' : outcome
    },
  }
}
