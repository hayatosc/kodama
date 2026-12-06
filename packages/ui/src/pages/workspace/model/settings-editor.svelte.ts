/** A single agent's editable settings and compare-and-swap autosaves. @module */
import { createSaveQueue, type SaveResult } from './outbox.js'

type Version<Edit> = { version: number; edit: Edit }

/** Keeps a dirty draft separate from both in-flight writes and externally stored versions. */
export function createSettingsEditor<Edit>(
  initial: Version<Edit>,
  same: (left: Edit, right: Edit) => boolean,
  write: (version: number, edit: Edit) => Promise<{ version: number; result: SaveResult }>,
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
  let retries = 0
  let decision = 0
  const queue = createSaveQueue()
  const dirty = () => !same(base.edit, draft)

  function reconcile() {
    if (writing || latest.version <= base.version) return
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
    if (writing || conflict || retryNeeded || !dirty()) return
    queue.schedule(save, delay)
  }

  async function save(): Promise<SaveResult> {
    if (conflict || retryNeeded) return 'unsaved'
    if (!dirty()) return 'saved'
    writing = true
    const submitted = draft
    try {
      const stored = await write(base.version, submitted)
      base = { version: stored.version, edit: submitted }
      if (latest.version < base.version) latest = base
      retries = 0
      return stored.result
    } catch (error) {
      failed(error)
      try {
        loaded(await read())
      } catch (readError) {
        failed(readError)
      }
      if (same(draft, submitted) && ++retries > 1) retryNeeded = true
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
    if (!keep) {
      try {
        const current = await read()
        if (decision !== sequence || !conflict) return
        if (current.version > latest.version) latest = current
      } catch (error) {
        failed(error)
        return
      }
    }
    base = latest
    if (!keep) draft = base.edit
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
    loaded,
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
      return conflict || dirty() ? 'unsaved' : outcome
    },
  }
}
