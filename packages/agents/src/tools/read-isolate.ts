import { deadline } from '../lib/deadline.ts'

export const READ_MS = 20_000

export type IsolateLoader = Pick<WorkerLoader, 'get'>

/**
 * Read an untrusted file in its own isolate, so that a file that exhausts memory or time ends only
 * that isolate. Throws `unreadable` for a damaged file and `timeout` when the isolate ends early.
 */
export async function readInIsolate(
  loader: IsolateLoader,
  name: string,
  code: () => WorkerLoaderWorkerCode,
  operation: string,
  bytes: Uint8Array,
  limits: Record<string, number>,
  parent: AbortSignal | undefined,
): Promise<unknown> {
  using budget = deadline(READ_MS, parent)
  budget.signal.throwIfAborted()
  const query = new URLSearchParams(
    Object.entries(limits).map(([limit, value]) => [limit, String(value)]),
  )
  let response: Response
  try {
    response = await loader
      .get(name, code)
      .getEntrypoint()
      .fetch(`https://file.invalid/${operation}?${query.toString()}`, {
        method: 'POST',
        body: new Uint8Array(bytes),
        signal: budget.signal,
      })
    if (response.ok) return await response.json()
  } catch (error) {
    parent?.throwIfAborted()
    throw new Error('timeout', { cause: error })
  }
  throw new Error(response.status === 422 ? 'unreadable' : 'timeout', {
    cause: new Error(`HTTP ${response.status}`),
  })
}
