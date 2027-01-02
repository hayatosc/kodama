import type { CodeCall } from '../../capabilities/code/execute.ts'
import { consumeMutationApproval } from '../approvals/permissions.ts'
import { assertAllowed } from '../runtime/guard.ts'
import type { AgentHarnessDeps } from './deps.ts'

export function createCodeHandler(deps: AgentHarnessDeps): CodeCall {
  return (input, api, context, output) =>
    deps.executeCode(
      input,
      () =>
        deps.serial(async () => {
          assertAllowed(deps.refusal)
          const settings = await deps.toolSettings()
          if (
            !settings?.tools.includes('execute_code') ||
            settings.toolPolicy?.execute_code === 'deny'
          )
            throw new Error('code_disabled')
        }),
      context.abortSignal,
      output,
      () => {
        deps.assertToolAllowed()
        consumeMutationApproval(api)
      },
    )
}
