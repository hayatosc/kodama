import type { ManagementDb } from '../control-plane/db.ts'
import { queries } from './queries/index.ts'

export interface SubscriptionLoginRow {
  requestId: string
  claimId: string
  claimedAt: number
  exchangeStartedAt: number | null
  postedAt: number | null
  abandonedAt: number | null
  sealedCredential: string | null
}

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

export async function findSubscriptionLogin(
  db: ManagementDb,
  requestId: string,
): Promise<SubscriptionLoginRow | undefined> {
  return (await queries.getSubscriptionLogin.run(db, { requestId })) ?? undefined
}

export async function startSubscriptionExchange(
  db: ManagementDb,
  params: { requestId: string; claimId: string; startedAt: number },
): Promise<boolean> {
  return (await queries.updateSubscriptionLoginExchange.run(db, params)) !== null
}

export async function markSubscriptionCodePosted(
  db: ManagementDb,
  params: { requestId: string; claimId: string; postedAt: number },
): Promise<boolean> {
  return (await queries.updateSubscriptionLoginPosted.run(db, params)) !== null
}

export async function keepSubscriptionCredential(
  db: ManagementDb,
  params: { requestId: string; claimId: string; sealedCredential: string },
): Promise<boolean> {
  return (await queries.updateSubscriptionLoginCredential.run(db, params)) !== null
}

export async function releaseSubscriptionLogin(
  db: ManagementDb,
  requestId: string,
  claimId: string,
): Promise<void> {
  await queries.deleteSubscriptionLoginClaim.run(db, { requestId, claimId })
}

export async function releaseRefusedSubscriptionLogin(
  db: ManagementDb,
  requestId: string,
  claimId: string,
): Promise<void> {
  await queries.deleteSubscriptionLoginRefusal.run(db, { requestId, claimId })
}

export async function abandonSubscriptionLogin(
  db: ManagementDb,
  params: { requestId: string; claimId: string; at: number },
): Promise<void> {
  await queries.updateSubscriptionLoginAbandon.run(db, params)
}

export async function forgetSubscriptionLogin(db: ManagementDb, requestId: string): Promise<void> {
  await queries.deleteSubscriptionLogin.run(db, { requestId })
}

export async function forgetExpiredSubscriptionLogins(
  db: ManagementDb,
  now: number,
): Promise<void> {
  await queries.deleteSubscriptionLoginsExpired.run(db, { now })
}

export async function recordSubscriptionClient(
  db: ManagementDb,
  params: { credentialId: string; clientId: string },
): Promise<void> {
  await queries.insertSubscriptionClient.run(db, params)
}

export async function subscriptionClient(
  db: ManagementDb,
  credentialId: string,
): Promise<string | undefined> {
  return (await queries.getSubscriptionClient.run(db, { credentialId }))?.clientId
}
