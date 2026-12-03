/**
 * The state of the revocation dialog: which credential it is open on, and the impact read after it
 * opened, which is what the operator confirms and what the server checks the revocation against.
 *
 * @module
 */

import { latestOnly, revokeImpact, type RevokeImpact } from './admin.js'
import type { AgentSummary, CredentialCoverage } from '@kodama/agents/protocol'

/** Fresh reads of the dialog's inputs; neither may answer from a cache. */
export interface RevokeReads {
  coverage(credentialId: string): Promise<Pick<CredentialCoverage, 'references' | 'agents'>>
  agents(): Promise<readonly Pick<AgentSummary, 'agentId' | 'pending'>[]>
}

/** The revocation dialog's state over `reads`. */
export function createRevokeReview(reads: RevokeReads) {
  const runs = latestOnly()
  let credentialId: string | undefined = $state()
  let impact: RevokeImpact | undefined = $state()
  return {
    /** The credential the dialog is open on. */
    get credentialId(): string | undefined {
      return credentialId
    },
    /** The impact read after the dialog last opened, once both reads finished. */
    get impact(): RevokeImpact | undefined {
      return impact
    },
    /**
     * Open on `id` and read its coverage, then the agent list. Only the latest opening applies
     * what it read, so a read that started before a close and reopen never enables confirmation.
     */
    async open(id: string): Promise<void> {
      const run = runs.start()
      credentialId = id
      impact = undefined
      let coverage
      try {
        coverage = await reads.coverage(id)
      } catch {
        // The dialog shows the coverage query's own error and offers to read it again.
        return
      }
      // Without the agent list, which agents run an older version is unknown, not "none".
      const listed = await reads.agents().then(
        (agents) => agents,
        () => undefined,
      )
      if (runs.isLatest(run)) impact = revokeImpact(coverage, listed)
    },
    close(): void {
      runs.start()
      credentialId = undefined
      impact = undefined
    },
  }
}

/** The dialog state {@link createRevokeReview} returns. */
export type RevokeReview = ReturnType<typeof createRevokeReview>
