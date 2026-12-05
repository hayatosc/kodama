/** The revocation dialog confirms only what its latest opening read. @module */

import { describe, expect, test } from 'vite-plus/test'
import { createRevokeReview, type RevokeReads } from './revoke.svelte.js'

type Coverage = Awaited<ReturnType<RevokeReads['coverage']>>

const coverage: Coverage = { agents: ['a', 'b'] }

/** Reads that answer only when the test says so, in the order the test chooses. */
function heldReads() {
  const coverageReads: PromiseWithResolvers<Coverage>[] = []
  const reads: RevokeReads = {
    coverage: () => {
      const read = Promise.withResolvers<Coverage>()
      coverageReads.push(read)
      return read.promise
    },
  }
  return { reads, coverageReads }
}

describe('createRevokeReview', () => {
  test('keeps confirmation off after a close and reopen until the second read finishes', async () => {
    const { reads, coverageReads } = heldReads()
    const review = createRevokeReview(reads)
    const first = review.open('k')
    review.close()
    const second = review.open('k')
    expect(review.agents).toBeUndefined()

    // The first opening's read finishes after the reopen.
    coverageReads[0]?.resolve(coverage)
    await first
    expect(review.credentialId).toBe('k')
    expect(review.agents).toBeUndefined()

    coverageReads[1]?.resolve(coverage)
    await second
    expect(review.agents).toEqual(['a', 'b'])
  })

  test('shows nothing to confirm while closed, even when a read finishes later', async () => {
    const { reads, coverageReads } = heldReads()
    const review = createRevokeReview(reads)
    const opened = review.open('k')
    review.close()
    coverageReads[0]?.resolve(coverage)
    await opened
    expect(review.credentialId).toBeUndefined()
    expect(review.agents).toBeUndefined()
  })

  test('confirms nothing when the coverage cannot be read', async () => {
    const review = createRevokeReview({
      coverage: async () => {
        throw new Error('unreachable')
      },
    })
    await review.open('k')
    expect(review.credentialId).toBe('k')
    expect(review.agents).toBeUndefined()
    expect(review.failure).toEqual(new Error('unreachable'))
  })

  test('clears a failed read when the dialog opens again', async () => {
    let fail = true
    const review = createRevokeReview({
      coverage: async () => {
        if (fail) throw new Error('unreachable')
        return coverage
      },
    })
    await review.open('k')
    fail = false
    await review.open('k')
    expect(review.failure).toBeUndefined()
    expect(review.agents).toEqual(['a', 'b'])
  })
})
