import type { Context } from '@earendil-works/chord/context'
import type { Harness } from '@earendil-works/pi-durable'
import type { SnapshotEvent } from '../../../protocol.ts'
import { snapshotOf } from './event-projection.ts'

export type { SnapshotEvent } from '../../../protocol.ts'
export type { AgentEventStream } from './event-types.ts'
export { watchEvents } from './event-watcher.ts'

export async function readSnapshot(harness: Harness, context: Context): Promise<SnapshotEvent> {
  const conversation = await harness.root(context)
  const watch = await conversation.watch(context)
  try {
    return snapshotOf(watch.value)
  } finally {
    await watch.stop()
  }
}
