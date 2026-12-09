/**
 * The claim SQL, against the management D1 database the other credential tests use.
 *
 * @module
 */
import { expect, it } from 'vite-plus/test'
import { uuidv7 } from '../lib/uuid.ts'
import { management } from '../testing/management.ts'
import {
  abandonSubscriptionLogin,
  claimSubscriptionLogin,
  findSubscriptionLogin,
  keepSubscriptionCredential,
  markSubscriptionCodePosted,
  releaseRefusedSubscriptionLogin,
  releaseSubscriptionLogin,
  startSubscriptionExchange,
} from './subscription-login.repository.ts'

const claimedAt = 1_700_000_000_000

async function claimed(): Promise<{ requestId: string; claimId: string }> {
  const requestId = uuidv7()
  const claimId = uuidv7()
  const held = await claimSubscriptionLogin(management, {
    requestId,
    claimId,
    claimedAt,
    staleBefore: 0,
    keepUntil: claimedAt + 86_400_000,
  })
  expect(held).toBe(true)
  return { requestId, claimId }
}

it('releases a claim that recorded a start but has not posted the code', async () => {
  const { requestId, claimId } = await claimed()
  expect(
    await startSubscriptionExchange(management, { requestId, claimId, startedAt: claimedAt + 1 }),
  ).toBe(true)
  await releaseSubscriptionLogin(management, requestId, claimId)
  expect(await findSubscriptionLogin(management, requestId)).toBeUndefined()
})

it('does not keep tokens once the login is abandoned', async () => {
  const { requestId, claimId } = await claimed()
  await abandonSubscriptionLogin(management, { requestId, claimId, at: claimedAt + 1 })
  const kept = await keepSubscriptionCredential(management, {
    requestId,
    claimId,
    sealedCredential: 'sealed',
  })
  expect(kept).toBe(false)
  expect((await findSubscriptionLogin(management, requestId))?.sealedCredential ?? null).toBeNull()
})

it('does not release a claim abandoned before the post was recorded', async () => {
  const { requestId, claimId } = await claimed()
  expect(
    await startSubscriptionExchange(management, { requestId, claimId, startedAt: claimedAt + 1 }),
  ).toBe(true)
  await abandonSubscriptionLogin(management, { requestId, claimId, at: claimedAt + 2 })
  await releaseSubscriptionLogin(management, requestId, claimId)
  const row = await findSubscriptionLogin(management, requestId)
  expect(row?.postedAt).toBeNull()
  expect(row?.abandonedAt).toBe(claimedAt + 2)
})

it('does not release a claim after the authorization code was posted', async () => {
  const { requestId, claimId } = await claimed()
  const startedAt = claimedAt + 1
  const postedAt = claimedAt + 2
  expect(await startSubscriptionExchange(management, { requestId, claimId, startedAt })).toBe(true)
  expect(await markSubscriptionCodePosted(management, { requestId, claimId, postedAt })).toBe(true)
  await releaseSubscriptionLogin(management, requestId, claimId)
  const row = await findSubscriptionLogin(management, requestId)
  expect(row?.postedAt).toBe(postedAt)
  expect(row?.exchangeStartedAt).toBe(startedAt)
})

it('releases a posted claim once the provider refused it without spending the code', async () => {
  const { requestId, claimId } = await claimed()
  expect(
    await startSubscriptionExchange(management, { requestId, claimId, startedAt: claimedAt + 1 }),
  ).toBe(true)
  expect(
    await markSubscriptionCodePosted(management, {
      requestId,
      claimId,
      postedAt: claimedAt + 2,
    }),
  ).toBe(true)
  await releaseRefusedSubscriptionLogin(management, requestId, claimId)
  expect(await findSubscriptionLogin(management, requestId)).toBeUndefined()
})

it('does not delete an unposted claim through the refusal release', async () => {
  const { requestId, claimId } = await claimed()
  expect(
    await startSubscriptionExchange(management, { requestId, claimId, startedAt: claimedAt + 1 }),
  ).toBe(true)
  await releaseRefusedSubscriptionLogin(management, requestId, claimId)
  expect(await findSubscriptionLogin(management, requestId)).toMatchObject({ postedAt: null })
})
