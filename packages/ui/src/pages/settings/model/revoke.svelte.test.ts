/** The revocation dialog confirms only what its latest opening read. @module */

import { describe, expect, test } from 'vite-plus/test'
import { createRevokeReview, type RevokeReads } from './revoke.svelte.js'

type Coverage = Awaited<ReturnType<RevokeReads['coverage']>>
type Agents = Awaited<ReturnType<RevokeReads['agents']>>

const coverage: Coverage = {
  references: [{ agentId: 'a', credentialId: 'k', provider: 'openai', version: 2 }],
  agents: ['a', 'b'],
}
const agents: Agents = [
  { agentId: 'a', pending: false },
  { agentId: 'b', pending: true },
]

/** Reads that answer only when the test says so, in the order the test chooses. */
function heldReads() {
  const coverageReads: PromiseWithResolvers<Coverage>[] = []
  const agentReads: PromiseWithResolvers<Agents>[] = []
  const reads: RevokeReads = {
    coverage: () => {
      const read = Promise.withResolvers<Coverage>()
      coverageReads.push(read)
      return read.promise
    },
    agents: () => {
      const read = Promise.withResolvers<Agents>()
      agentReads.push(read)
      return read.promise
    },
  }
  return { reads, coverageReads, agentReads }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('createRevokeReview', () => {
  test('keeps confirmation off after a close and reopen until the second reads finish', async () => {
    const { reads, coverageReads, agentReads } = heldReads()
    const review = createRevokeReview(reads)
    const first = review.open('k')
    review.close()
    const second = review.open('k')
    expect(review.impact).toBeUndefined()

    // The first opening's reads finish after the reopen.
    coverageReads[0]?.resolve(coverage)
    await settle()
    agentReads[0]?.resolve(agents)
    await first
    expect(review.credentialId).toBe('k')
    expect(review.impact).toBeUndefined()

    coverageReads[1]?.resolve(coverage)
    await settle()
    expect(review.impact).toBeUndefined()
    agentReads[1]?.resolve(agents)
    await second
    expect(review.impact).toMatchObject({ selecting: ['a'], maybe: ['b'] })
  })

  test('shows nothing to confirm while closed, even when a read finishes later', async () => {
    const { reads, coverageReads, agentReads } = heldReads()
    const review = createRevokeReview(reads)
    const opened = review.open('k')
    review.close()
    coverageReads[0]?.resolve(coverage)
    await settle()
    agentReads[0]?.resolve(agents)
    await opened
    expect(review.credentialId).toBeUndefined()
    expect(review.impact).toBeUndefined()
  })

  test('warns about every other granted agent when the agent list cannot be read', async () => {
    const review = createRevokeReview({
      coverage: async () => coverage,
      agents: async () => {
        throw new Error('unreachable')
      },
    })
    await review.open('k')
    expect(review.impact).toMatchObject({ maybe: ['b'], pendingUnknown: true })
  })

  test('confirms nothing when the coverage cannot be read', async () => {
    const review = createRevokeReview({
      coverage: async () => {
        throw new Error('unreachable')
      },
      agents: async () => agents,
    })
    await review.open('k')
    expect(review.credentialId).toBe('k')
    expect(review.impact).toBeUndefined()
    expect(review.failure).toEqual(new Error('unreachable'))
  })

  test('clears a failed read when the dialog opens again', async () => {
    let fail = true
    const review = createRevokeReview({
      coverage: async () => {
        if (fail) throw new Error('unreachable')
        return coverage
      },
      agents: async () => agents,
    })
    await review.open('k')
    fail = false
    await review.open('k')
    expect(review.failure).toBeUndefined()
    expect(review.impact).toMatchObject({ selecting: ['a'] })
  })
})
