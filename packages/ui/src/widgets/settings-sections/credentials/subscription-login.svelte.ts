import type { SubscriptionLoginStart } from '@kodama/agents/protocol'

export function createSubscriptionLogin() {
  const session = $state<{
    pending: SubscriptionLoginStart | undefined
    starts: number
    starting: boolean
    finishing: boolean
  }>({ pending: undefined, starts: 0, starting: false, finishing: false })
  return session
}
