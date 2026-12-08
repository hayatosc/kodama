/**
 * The state of the revocation dialog: which credential it is open on, and the agents read after it
 * opened that use the credential's provider, which is what the operator confirms. The dialog shows
 * and confirms only this state, so it never confirms agents it does not show.
 *
 * @module
 */

import { latestOnly } from './admin.js'
import type { CredentialCoverage } from '@kodama/agents/protocol'

/** A fresh read of the dialog's input, answering its own call only, never from a cache. */
export interface RevokeReads {
  coverage(credentialId: string): Promise<{
    credential: Pick<CredentialCoverage['credential'], 'status'>
    agents: CredentialCoverage['agents']
  }>
}

/** The revocation dialog's state over `reads`. */
export function createRevokeReview(reads: RevokeReads, onrevoked: () => void) {
  const runs = latestOnly()
  let credentialId: string | undefined = $state()
  let agents: readonly string[] | undefined = $state()
  let failure: unknown = $state()
  return {
    /** The credential the dialog is open on. */
    get credentialId(): string | undefined {
      return credentialId
    },
    /** The agents that lose the credential, read after the dialog last opened. */
    get agents(): readonly string[] | undefined {
      return agents
    },
    /** Why the read after the dialog last opened failed; nothing can be confirmed then. */
    get failure(): unknown {
      return failure
    },
    /**
     * Open on `id` and read who it reaches. Only the latest opening applies what it read, so a
     * read that started before a close and reopen never enables confirmation.
     */
    async open(id: string): Promise<void> {
      const run = runs.start()
      credentialId = id
      agents = undefined
      failure = undefined
      try {
        const coverage = await reads.coverage(id)
        if (!runs.isLatest(run)) return
        if (coverage.credential.status === 'revoked') {
          credentialId = undefined
          onrevoked()
        } else agents = coverage.agents
      } catch (error) {
        if (runs.isLatest(run)) failure = error
      }
    },
    /** A native close can arrive after another credential's dialog has opened. */
    close(id: string): void {
      if (credentialId !== id) return
      runs.start()
      credentialId = undefined
      agents = undefined
      failure = undefined
    },
  }
}

/** The dialog state {@link createRevokeReview} returns. */
export type RevokeReview = ReturnType<typeof createRevokeReview>
