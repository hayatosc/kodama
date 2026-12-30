import { answerWithin, LONG_ANSWER_MS } from '#shared/api/answer-within.js'
import { latestOnly } from './admin.js'
import type { CredentialCoverage, ReviewedCredentialRevocation } from '@kodama/agents/protocol'

export interface RevokeReads {
  coverage(credentialId: string): Promise<{
    credential: Pick<CredentialCoverage['credential'], 'status'>
    agents: CredentialCoverage['agents']
  }>
}

export function createRevokeReview(reads: RevokeReads, onrevoked: () => void) {
  const runs = latestOnly()
  let credentialId: string | undefined = $state()
  let agents: readonly string[] | undefined = $state()
  let changed = $state(false)
  let failure: unknown = $state()
  return {
    get credentialId(): string | undefined {
      return credentialId
    },
    get agents(): readonly string[] | undefined {
      return agents
    },
    get failure(): unknown {
      return failure
    },
    async open(id: string): Promise<void> {
      const run = runs.start()
      credentialId = id
      agents = undefined
      changed = false
      failure = undefined
      try {
        const coverage = await answerWithin(reads.coverage(id))
        if (!runs.isLatest(run)) return
        if (coverage.credential.status === 'revoked') {
          credentialId = undefined
          onrevoked()
        } else agents = coverage.agents
      } catch (error) {
        if (runs.isLatest(run)) failure = error
      }
    },
    get changed(): boolean {
      return changed
    },
    async confirm(
      id: string,
      revoke: (review: {
        credentialId: string
        reviewedAgents: string[]
      }) => Promise<ReviewedCredentialRevocation>,
    ) {
      if (credentialId !== id || agents === undefined) return
      const run = runs.start()
      try {
        const result = await answerWithin(
          revoke({ credentialId: id, reviewedAgents: [...agents] }),
          LONG_ANSWER_MS,
        )
        if (runs.isLatest(run)) {
          if (result.status === 'coverage_changed') {
            agents = result.affectedAgents
            changed = true
          } else this.close(id)
        }
        return result.status
      } catch (error) {
        if (runs.isLatest(run)) this.close(id)
        throw error
      }
    },
    close(id: string): void {
      if (credentialId !== id) return
      runs.start()
      credentialId = undefined
      agents = undefined
      changed = false
      failure = undefined
    },
  }
}
