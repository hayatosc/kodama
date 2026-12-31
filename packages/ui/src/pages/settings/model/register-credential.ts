import { answerWithin, LONG_ANSWER_MS } from '#shared/api/answer-within.js'
import { reasonOf } from '#shared/api/failure.js'
import { toastFailure } from '#shared/lib/toast-failure.js'
import { registerCredential } from '../api/settings.remote.js'
import { reportCredentialChanged, reportRegistration } from './feedback.js'
import type { createRegistrationIds } from './registration-ids.js'

export interface SubmitCredentialRegistrationOptions {
  provider: string
  secret: string
  expectedCredentialId: string | null
  registrationId: ReturnType<typeof createRegistrationIds>
  onRegistered: () => void
  onSettled: () => void
}

export async function submitCredentialRegistration({
  provider,
  secret,
  expectedCredentialId,
  registrationId,
  onRegistered,
  onSettled,
}: SubmitCredentialRegistrationOptions): Promise<void> {
  let attempt: Awaited<ReturnType<typeof registrationId>> | undefined
  try {
    const inputs = { provider, secret }
    attempt = await registrationId(provider, secret)
    const receipt = await answerWithin(
      registerCredential({
        requestId: attempt.requestId,
        expectedCredentialId,
        ...inputs,
      }),
      LONG_ANSWER_MS,
    )
    attempt.done()
    onRegistered()
    reportRegistration(receipt, '認証情報を登録しました')
  } catch (error) {
    if (reasonOf(error) === 'credential_changed') reportCredentialChanged()
    else {
      const outcome = toastFailure(
        {
          refused: '認証情報を登録できませんでした',
          unknown: '認証情報を登録できたか分かりません',
        },
        error,
      )
      if (outcome === 'refused') attempt?.done()
    }
  } finally {
    onSettled()
  }
}
