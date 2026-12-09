/**
 * Data access for ChatGPT logins being finished: the claim on a login's single-use authorization
 * code, and the sealed tokens it was exchanged for until they are registered; and the client each
 * registered subscription signed in with.
 *
 * @module
 */
import type { ManagementDb } from '../control-plane/db.ts'
import { queries } from './queries/index.ts'

/** A login some finish has claimed. */
export interface SubscriptionLoginRow {
  requestId: string
  /** The claim's own ID; a holder whose claim was taken over no longer matches it. */
  claimId: string
  claimedAt: number
  /** When the holder started exchanging the code; no other finish may exchange it after. */
  exchangeStartedAt: number | null
  /** When the holder sent the authorization code. A release after this refuses. */
  postedAt: number | null
  /** When the holder gave the login up after an exchange whose outcome it cannot know. */
  abandonedAt: number | null
  /** The exchanged tokens, sealed; absent until the exchange succeeds. */
  sealedCredential: string | null
}

/**
 * Claim `requestId` for one exchange as `claimId`: a new claim, or one older than `staleBefore`
 * whose holder stopped before it started exchanging the code.
 *
 * @returns Whether this caller holds the claim.
 */
export async function claimSubscriptionLogin(
  db: ManagementDb,
  params: {
    requestId: string
    claimId: string
    claimedAt: number
    staleBefore: number
    keepUntil: number
  },
): Promise<boolean> {
  return (await queries.insertSubscriptionLoginClaim.run(db, params)) !== null
}

/** The claim on `requestId`, if any. */
export async function findSubscriptionLogin(
  db: ManagementDb,
  requestId: string,
): Promise<SubscriptionLoginRow | undefined> {
  return (await queries.getSubscriptionLogin.run(db, { requestId })) ?? undefined
}

/**
 * Record that `claimId` starts exchanging the code. Takeover stops. The code is not sent yet.
 *
 * @returns Whether `claimId` still held the claim; if not, it must not exchange.
 */
export async function startSubscriptionExchange(
  db: ManagementDb,
  params: { requestId: string; claimId: string; startedAt: number },
): Promise<boolean> {
  return (await queries.updateSubscriptionLoginExchange.run(db, params)) !== null
}

/**
 * Record that `claimId` is sending the authorization code.
 *
 * @returns Whether `claimId` still held the claim and the post was recorded. The code must not be
 *   sent when this is false.
 */
export async function markSubscriptionCodePosted(
  db: ManagementDb,
  params: { requestId: string; claimId: string; postedAt: number },
): Promise<boolean> {
  return (await queries.updateSubscriptionLoginPosted.run(db, params)) !== null
}

/**
 * Keep the sealed tokens an exchange returned, so registration can be retried without it.
 *
 * @returns Whether `claimId` still held an unabandoned claim and the tokens were kept.
 */
export async function keepSubscriptionCredential(
  db: ManagementDb,
  params: { requestId: string; claimId: string; sealedCredential: string },
): Promise<boolean> {
  return (await queries.updateSubscriptionLoginCredential.run(db, params)) !== null
}

/**
 * Give up `claimId`'s claim before the code is sent, unless it was taken over, kept tokens, or
 * abandoned. A recorded post stays: a refusal deletes it on its own, and a post that may have
 * spent the code is abandoned.
 */
export async function releaseSubscriptionLogin(
  db: ManagementDb,
  requestId: string,
  claimId: string,
): Promise<void> {
  await queries.deleteSubscriptionLoginClaim.run(db, { requestId, claimId })
}

/**
 * Delete `claimId`'s claim after the provider refused the post without spending the code.
 * The generic release refuses once the code was sent; this delete requires that post.
 */
export async function releaseRefusedSubscriptionLogin(
  db: ManagementDb,
  requestId: string,
  claimId: string,
): Promise<void> {
  await queries.deleteSubscriptionLoginRefusal.run(db, { requestId, claimId })
}

/**
 * Give the login up for good after `claimId` sent the code and cannot know whether it was spent,
 * so every later finish asks to sign in again instead of waiting out the claim.
 */
export async function abandonSubscriptionLogin(
  db: ManagementDb,
  params: { requestId: string; claimId: string; at: number },
): Promise<void> {
  await queries.updateSubscriptionLoginAbandon.run(db, params)
}

/** Forget a login once its credential is registered. */
export async function forgetSubscriptionLogin(db: ManagementDb, requestId: string): Promise<void> {
  await queries.deleteSubscriptionLogin.run(db, { requestId })
}

/** Forget logins kept past `now`, with any tokens they kept. */
export async function forgetExpiredSubscriptionLogins(
  db: ManagementDb,
  now: number,
): Promise<void> {
  await queries.deleteSubscriptionLoginsExpired.run(db, { now })
}

/** Record the client `credentialId` signed in with; a recorded one stays. */
export async function recordSubscriptionClient(
  db: ManagementDb,
  params: { credentialId: string; clientId: string },
): Promise<void> {
  await queries.insertSubscriptionClient.run(db, params)
}

/** The client `credentialId` signed in with, which signing in again reuses, if it was recorded. */
export async function subscriptionClient(
  db: ManagementDb,
  credentialId: string,
): Promise<string | undefined> {
  return (await queries.getSubscriptionClient.run(db, { credentialId }))?.clientId
}
