import { browser } from '$app/env'
import type { RemoteQuery } from '$app/server'

export const STREAM_DEADLINE_MS = 3_000

export type Streamed<T> = { value: T } | { arriving: Promise<T | undefined> } | undefined

export type StreamedQuery<T> = {
  readonly current: T | undefined
  readonly error: RemoteQuery<T>['error']
  readonly loading: boolean
  readonly ready: boolean
  refresh: () => Promise<void>
  catch: <Fallback>(onrejected: (reason: unknown) => Fallback) => Promise<T | Fallback>
}

export function createStreamedValue<T>(first: Streamed<T>): { readonly current: T | undefined } {
  let current = $state.raw(first && 'value' in first ? first.value : undefined)
  if (browser && first && 'arriving' in first)
    void first.arriving.then(
      (value) => {
        current = value
      },
      () => undefined,
    )
  return {
    get current() {
      return current
    },
  }
}

export function createStreamedQuery<T>(
  open: () => StreamedQuery<T> & Pick<RemoteQuery<T>, 'set'>,
  first: Streamed<T>,
): StreamedQuery<T> {
  if (!first) return open()
  if (!browser) {
    const ready = 'value' in first
    return {
      current: ready ? first.value : undefined,
      error: undefined,
      loading: !ready,
      ready,
      refresh: () => open().refresh(),
      catch: (onrejected) => open().catch(onrejected),
    }
  }
  if ('value' in first) {
    const query = open()
    query.set(first.value)
    return query
  }

  let opened: ReturnType<typeof open> | undefined
  const query = () => (opened ??= open())
  let arriving = $state(true)
  const arrived = Promise.race([
    first.arriving,
    new Promise<undefined>((resolve) => {
      setTimeout(resolve, STREAM_DEADLINE_MS)
    }),
  ])
    .catch(() => undefined)
    .then((value) => {
      if (arriving && value !== undefined && !query().ready) query().set(value)
      arriving = false
    })

  return {
    get current() {
      return arriving ? undefined : query().current
    },
    get error() {
      return arriving ? undefined : query().error
    },
    get loading() {
      return arriving || query().loading
    },
    get ready() {
      return !arriving && query().ready
    },
    refresh() {
      arriving = false
      return query().refresh()
    },
    catch: (onrejected) => arrived.then(() => query().catch(onrejected)),
  }
}
