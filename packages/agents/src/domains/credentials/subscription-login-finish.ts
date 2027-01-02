import * as v from 'valibot'
import { advancePiSubscriptionLogin, readPiLoginId } from './login-client.ts'
import { seal, unseal } from './login-seal.ts'
import type { ManagementCall } from '../registry/call.ts'
import type { AgentEnv } from '../../env.ts'
import type { CredentialMetadata, SubscriptionLoginStart } from '../../protocol.ts'
import { registeredCredential } from './management.ts'
import {
  abandonSubscriptionLogin,
  claimSubscriptionLogin,
  findSubscriptionLogin,
  forgetExpiredSubscriptionLogins,
  keepSubscriptionCredential,
  markSubscriptionCodePosted,
  releaseRefusedSubscriptionLogin,
  releaseSubscriptionLogin,
  startSubscriptionExchange,
} from './subscription-login-db.ts'
import { authorization, exchange } from './subscription-login-exchange.ts'
import { register } from './subscription-login-register.ts'
import {
  CLAIM_MS,
  credentialContext,
  EXCHANGE_MS,
  failed,
  finishSchema,
  KEEP_ATTEMPTS,
  KEEP_MS,
  keptSchema,
  POLL_MS,
  readSealedLogin,
  RELEASE_ATTEMPTS,
  unsealPending,
  WAIT_MS,
  type PendingLogin,
} from './subscription-login-shared.ts'

async function finishClaimed(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1'>,
  pending: PendingLogin,
  code: { code: string; clientId: string },
  claim: { claimId: string; claimedAt: number },
  expectedCredentialId: string | null | undefined,
): Promise<CredentialMetadata | undefined> {
  const { requestId } = pending
  const release = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < RELEASE_ATTEMPTS; attempt++) {
      try {
        await releaseSubscriptionLogin(call.db, requestId, claim.claimId)
        return true
      } catch {}
    }
    console.error(`Releasing subscription login ${requestId} failed`)
    return false
  }
  const releaseRefused = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < RELEASE_ATTEMPTS; attempt++) {
      try {
        await releaseRefusedSubscriptionLogin(call.db, requestId, claim.claimId)
        return true
      } catch {}
    }
    console.error(`Releasing refused subscription login ${requestId} failed`)
    return false
  }
  const abandon = async () => {
    try {
      await abandonSubscriptionLogin(call.db, { requestId, claimId: claim.claimId, at: Date.now() })
    } catch {
      console.error(`Abandoning subscription login ${requestId} failed`)
    }
  }
  const timeLeft = () => Date.now() + EXCHANGE_MS < claim.claimedAt + CLAIM_MS
  const expired = () => pending.expiresAt <= Date.now()
  try {
    const late = await registeredCredential(call, requestId)
    if (late) {
      await release()
      return late
    }
    if (expired()) {
      await release()
      throw failed('expired')
    }
    if (!timeLeft()) {
      await release()
      return undefined
    }
    if (!(await startSubscriptionExchange(call.db, { ...claim, requestId, startedAt: Date.now() })))
      return undefined
  } catch (error) {
    await release()
    throw error
  }
  if (expired()) {
    if (!(await release())) throw failed('sign_in_again')
    throw failed('expired')
  }
  if (!timeLeft()) {
    if (!(await release())) throw failed('sign_in_again')
    return undefined
  }
  try {
    if (
      !(await markSubscriptionCodePosted(call.db, {
        requestId,
        claimId: claim.claimId,
        postedAt: Date.now(),
      }))
    )
      return undefined
  } catch (error) {
    await release()
    throw error
  }
  const exchanged = await exchange(code.code, code.clientId, pending, Date.now())
  if (!('tokens' in exchanged)) {
    if (exchanged.spent) await abandon()
    else if (!(await releaseRefused())) throw failed('sign_in_again')
    throw exchanged.error
  }
  const kept = { secret: JSON.stringify(exchanged.tokens), clientId: code.clientId }
  const sealedCredential = await seal(
    JSON.stringify(kept),
    credentialContext(requestId),
    env.CREDENTIAL_KEK_V1,
  )
  let keptCopy = false
  for (let attempt = 0; attempt < KEEP_ATTEMPTS; attempt++) {
    try {
      keptCopy = await keepSubscriptionCredential(call.db, {
        requestId,
        claimId: claim.claimId,
        sealedCredential,
      })
      break
    } catch {}
  }
  try {
    return await register(call, env, pending, kept, expectedCredentialId)
  } catch (error) {
    let registered: CredentialMetadata | undefined
    let copy: string | null | undefined
    try {
      registered = await registeredCredential(call, requestId)
      if (!registered && !keptCopy)
        copy = (await findSubscriptionLogin(call.db, requestId))?.sealedCredential
    } catch {
      throw error
    }
    if (registered) return registered
    if (keptCopy || copy) throw error
    await abandon()
    throw failed('sign_in_again')
  }
}

export async function finishSubscriptionLogin(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1' | 'AGENTS'>,
  request: unknown,
): Promise<CredentialMetadata | SubscriptionLoginStart> {
  const input = v.safeParse(finishSchema, request)
  if (!input.success) throw new TypeError('Invalid subscription login')
  const sealed = await readSealedLogin(input.output.login, env.CREDENTIAL_KEK_V1)
  const loginId = await readPiLoginId(sealed)
  if (loginId) return advancePiSubscriptionLogin(env, loginId, input.output.callbackUrl)
  const pending = await unsealPending(input.output.login, env.CREDENTIAL_KEK_V1)
  const { requestId } = pending
  await forgetExpiredSubscriptionLogins(call.db, call.now)
  const deadline = Date.now() + WAIT_MS
  for (;;) {
    const registered = await registeredCredential(call, requestId)
    if (registered) return registered
    const login = await findSubscriptionLogin(call.db, requestId)
    if (login?.sealedCredential) {
      const text = await unseal(
        login.sealedCredential,
        credentialContext(requestId),
        env.CREDENTIAL_KEK_V1,
      )
      let kept
      try {
        kept = v.parse(keptSchema, JSON.parse(text))
      } catch {
        throw failed('invalid_login')
      }
      return register(call, env, pending, kept, input.output.expectedCredentialId)
    }
    if (
      login?.abandonedAt != null ||
      (login?.exchangeStartedAt != null && login.claimedAt <= Date.now() - CLAIM_MS)
    )
      throw failed('sign_in_again')
    if (pending.expiresAt <= Date.now()) throw failed('expired')
    const code = authorization(input.output.callbackUrl, pending)
    const claim = { claimId: crypto.randomUUID(), claimedAt: Date.now() }
    const claimed = await claimSubscriptionLogin(call.db, {
      requestId,
      ...claim,
      staleBefore: claim.claimedAt - CLAIM_MS,
      keepUntil: pending.expiresAt + KEEP_MS,
    })
    if (claimed) {
      const finished = await finishClaimed(
        call,
        env,
        pending,
        code,
        claim,
        input.output.expectedCredentialId,
      )
      if (finished) return finished
    }
    if (Date.now() >= deadline) throw failed('in_progress')
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
}
