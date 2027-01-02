import type { OutboxSend } from '../../capabilities/outbox.ts'
import { sendAgentOutbox } from '../chat/outbox.ts'
import { assertAllowed } from '../runtime/guard.ts'
import type { AgentHarnessDeps } from './deps.ts'

export function createOutboxHandler(deps: AgentHarnessDeps): OutboxSend {
  return (call, api, invocation) =>
    deps.serial(async () => {
      assertAllowed(deps.refusal)
      const settings = await deps.toolSettings()
      if (!settings?.tools.includes('send_outbox') || settings.toolPolicy?.send_outbox === 'deny')
        throw new Error('outbox_disabled')
      return sendAgentOutbox(
        await deps.local(),
        deps.storage,
        api,
        invocation,
        call,
        () => assertAllowed(deps.refusal),
        await deps.harness(),
      )
    })
}
