/** The replayable part of a subscription sign-in, owned by the settings dialog. @module */
import type { SubscriptionLoginStart } from '@kodama/agents/protocol'

/** Only the sealed start survives navigation; the pasted callback belongs to the form. */
export function createSubscriptionLogin() {
  const session = $state<{
    pending: SubscriptionLoginStart | undefined
    starts: number
    starting: boolean
    finishing: boolean
  }>({ pending: undefined, starts: 0, starting: false, finishing: false })
  return session
}
