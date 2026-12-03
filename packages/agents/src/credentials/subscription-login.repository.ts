/**
 * Data access for ChatGPT logins being finished: the claim on a login's single-use authorization
 * code, and the sealed tokens it was exchanged for until they are registered.
 *
 * @module
 */
import type { ManagementDb } from '../control-plane/db.ts'
import { queries } from './queries/index.ts'

/** A login some finish has claimed. */
export interface SubscriptionLoginRow {
  requestId: string
  claimedAt: number
  /** The exchanged tokens, sealed; absent until the exchange succeeds. */
  sealedCredential: string | null
}

/**
 * Claim `requestId` for one exchange: a new claim, or one whose holder stopped before keeping any
 * tokens and is older than `staleBefore`.
 *
 * @returns Whether this caller holds the claim.
 */
export async function claimSubscriptionLogin(
  db: ManagementDb,
  params: { requestId: string; claimedAt: number; staleBefore: number; keepUntil: number },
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

/** Keep the sealed tokens an exchange returned, so registration can be retried without it. */
export async function keepSubscriptionCredential(
  db: ManagementDb,
  params: { requestId: string; sealedCredential: string },
): Promise<void> {
  await queries.updateSubscriptionLoginCredential.run(db, params)
}

/** Give up a claim whose exchange failed, unless tokens were kept. */
export async function releaseSubscriptionLogin(db: ManagementDb, requestId: string): Promise<void> {
  await queries.deleteSubscriptionLoginClaim.run(db, { requestId })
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
