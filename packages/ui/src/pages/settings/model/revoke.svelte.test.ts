/** The revocation dialog confirms only what its latest opening read. @module */

import { describe, expect, test, vi } from 'vite-plus/test'
import { createRevokeReview, type RevokeReads } from './revoke.svelte.js'

type Coverage = Awaited<ReturnType<RevokeReads['coverage']>>

const coverage: Coverage = { credential: { status: 'active' }, agents: ['a', 'b'] }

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
  test('dismisses an already revoked credential without offering any revocation', async () => {
    const { reads, coverageReads } = heldReads()
    const onrevoked = vi.fn()
    const review = createRevokeReview(reads, onrevoked)
    const opened = review.open('replaced')
    coverageReads[0]?.resolve({ credential: { status: 'revoked' }, agents: [] })
    await opened
    expect(review.credentialId).toBeUndefined()
    expect(review.agents).toBeUndefined()
    expect(onrevoked).toHaveBeenCalledOnce()
  })

  test('keeps confirmation off after a close and reopen until the second read finishes', async () => {
    const { reads, coverageReads } = heldReads()
    const onrevoked = vi.fn()
    const review = createRevokeReview(reads, onrevoked)
    const first = review.open('k')
    review.close('k')
    const second = review.open('k')
    expect(review.agents).toBeUndefined()

    // The first opening's read finishes after the reopen.
    coverageReads[0]?.resolve({ credential: { status: 'revoked' }, agents: [] })
    await first
    expect(onrevoked).not.toHaveBeenCalled()
    expect(review.credentialId).toBe('k')
    expect(review.agents).toBeUndefined()

    coverageReads[1]?.resolve(coverage)
    await second
    expect(review.agents).toEqual(['a', 'b'])
  })

  test('a late close from the previous credential leaves the current coverage read intact', async () => {
    const { reads, coverageReads } = heldReads()
    const review = createRevokeReview(reads, vi.fn())
    const first = review.open('first')
    const second = review.open('second')
    review.close('first')
    coverageReads[0]?.resolve(coverage)
    await first
    expect(review.credentialId).toBe('second')
    expect(review.agents).toBeUndefined()
    coverageReads[1]?.resolve({ credential: { status: 'active' }, agents: ['c'] })
    await second
    expect(review.agents).toEqual(['c'])
  })

  test('a refused confirmation requires a second click with the new agent identities', async () => {
    const review = createRevokeReview({ coverage: async () => coverage }, vi.fn())
    const revoke = vi.fn(
      async ({ credentialId }: { credentialId: string; reviewedAgents: string[] }) => ({
        credentialId,
        status: 'coverage_changed' as const,
        affectedAgents: ['b', 'c'],
      }),
    )
    await review.open('k')
    await review.confirm('k', revoke)
    expect(revoke.mock.calls).toEqual([[{ credentialId: 'k', reviewedAgents: ['a', 'b'] }]])
    expect(review.changed).toBe(true)
    expect(review.agents).toEqual(['b', 'c'])
    await review.confirm('k', revoke)
    expect(revoke).toHaveBeenLastCalledWith({ credentialId: 'k', reviewedAgents: ['b', 'c'] })
  })

  test('a refused confirmation arriving after reopen cannot overwrite the newer review', async () => {
    const review = createRevokeReview({ coverage: async () => coverage }, vi.fn())
    await review.open('k')
    const held = Promise.withResolvers<void>()
    const confirming = review.confirm('k', async ({ credentialId }) => {
      await held.promise
      return { credentialId, status: 'coverage_changed', affectedAgents: ['obsolete'] }
    })
    review.close('k')
    await review.open('k')
    held.resolve()
    await confirming
    expect(review.changed).toBe(false)
    expect(review.agents).toEqual(['a', 'b'])
  })

  test('shows nothing to confirm while closed, even when a read finishes later', async () => {
    const { reads, coverageReads } = heldReads()
    const review = createRevokeReview(reads, vi.fn())
    const opened = review.open('k')
    review.close('k')
    coverageReads[0]?.resolve(coverage)
    await opened
    expect(review.credentialId).toBeUndefined()
    expect(review.agents).toBeUndefined()
  })

  test('confirms nothing when the coverage cannot be read', async () => {
    const review = createRevokeReview(
      {
        coverage: async () => {
          throw new Error('unreachable')
        },
      },
      vi.fn(),
    )
    await review.open('k')
    expect(review.credentialId).toBe('k')
    expect(review.agents).toBeUndefined()
    expect(review.failure).toEqual(new Error('unreachable'))
  })

  test('clears a failed read when the dialog opens again', async () => {
    let fail = true
    const review = createRevokeReview(
      {
        coverage: async () => {
          if (fail) throw new Error('unreachable')
          return coverage
        },
      },
      vi.fn(),
    )
    await review.open('k')
    fail = false
    await review.open('k')
    expect(review.failure).toBeUndefined()
    expect(review.agents).toEqual(['a', 'b'])
  })
})
