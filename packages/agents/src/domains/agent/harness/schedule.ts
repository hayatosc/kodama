import type { ScheduleTools } from '../../capabilities/scheduled-tasks.ts'
import { consumeMutationApproval, mutationResume } from '../approvals/permissions.ts'
import { assertAllowed } from '../runtime/guard.ts'
import {
  armScheduling,
  mutateSchedule,
  readSchedules,
  rearmScheduling,
} from '../scheduling/scheduling.ts'
import type { AgentHarnessDeps } from './deps.ts'

export function createScheduleHandler(deps: AgentHarnessDeps): ScheduleTools {
  return (call, api, invocation) =>
    deps.serial(async () => {
      assertAllowed(deps.refusal)
      const settings = await deps.toolSettings()
      const tool =
        call.operation === 'create'
          ? 'schedule_task'
          : call.operation === 'cancel'
            ? 'cancel_scheduled_task'
            : call.operation === 'update'
              ? 'update_scheduled_task'
              : 'list_scheduled_tasks'
      if (!settings?.tools.includes(tool) || settings.toolPolicy?.[tool] === 'deny')
        throw new Error('schedule_disabled')
      const local = await deps.local()
      if (call.operation === 'list') return JSON.stringify(readSchedules(local, call))
      await armScheduling(deps.storage)
      const result = await mutateSchedule(
        local,
        await deps.harness(),
        call,
        api,
        invocation,
        () => assertAllowed(deps.refusal),
        () => consumeMutationApproval(api),
        mutationResume(api),
      )
      await rearmScheduling(local, deps.storage)
      return JSON.stringify(result)
    })
}
