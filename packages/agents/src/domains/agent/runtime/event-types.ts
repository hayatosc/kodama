import type { Context } from '@earendil-works/chord/context'
import type { CommitPublication, SubmissionId, WatchEnd } from '@earendil-works/pi-durable'
import type { AgentEvent, SnapshotEvent } from '../../../protocol.ts'

export type Publication = Pick<CommitPublication, 'changes'>

declare module '@earendil-works/pi-durable' {
  interface Session {
    followCommits(listener: (publication: Publication, context: Context) => void): () => void
  }
}

export interface AgentEventStream {
  readonly snapshot: SnapshotEvent
  hasQueuedSubmission(id: SubmissionId): boolean
  start(listener: (events: readonly AgentEvent[], context: Context) => Promise<void>): void
  stop(): Promise<WatchEnd>
  readonly closed: Promise<WatchEnd>
}
