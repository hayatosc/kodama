/**
 * Data access for ChatGPT logins being finished: the claim on a login's single-use authorization
 * code, and the sealed tokens it was exchanged for until they are registered; and the account each
 * registered subscription signed in as.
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
 * Record that `claimId` starts exchanging the code, which spends it.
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
 * Keep the sealed tokens an exchange returned, so registration can be retried without it.
 *
 * @returns Whether `claimId` still held the claim and the tokens were kept.
 */
export async function keepSubscriptionCredential(
  db: ManagementDb,
  params: { requestId: string; claimId: string; sealedCredential: string },
): Promise<boolean> {
  return (await queries.updateSubscriptionLoginCredential.run(db, params)) !== null
}

/** Give up `claimId`'s claim after its exchange failed, unless it was taken over or kept tokens. */
export async function releaseSubscriptionLogin(
  db: ManagementDb,
  requestId: string,
  claimId: string,
): Promise<void> {
  await queries.deleteSubscriptionLoginClaim.run(db, { requestId, claimId })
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

/** What is recorded for a credential a sign-in registered. */
export interface SubscriptionAccount {
  /** The client ChatGPT issued to this installation, which signing in again reuses. */
  clientId: string
  /** A keyed hash of the verified user and workspace, or `null` when they could not be verified. */
  accountRef: string | null
}

/** Record the client and account `credentialId` signed in with; a recorded one stays. */
export async function recordSubscriptionAccount(
  db: ManagementDb,
  params: { credentialId: string } & SubscriptionAccount,
): Promise<void> {
  await queries.insertSubscriptionAccount.run(db, params)
}

/** The client and account `credentialId` signed in with, if they were recorded. */
export async function subscriptionAccount(
  db: ManagementDb,
  credentialId: string,
): Promise<SubscriptionAccount | undefined> {
  return (await queries.getSubscriptionAccount.run(db, { credentialId })) ?? undefined
}
