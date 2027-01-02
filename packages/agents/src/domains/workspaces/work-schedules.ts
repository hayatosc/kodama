import type {
  WorkScheduleControlRequest,
  WorkScheduleCreateRequest,
  WorkScheduleView,
} from '../../protocol.ts'
import type { LocalDb } from '../object-storage/db.ts'
import type { WorkspaceState } from './types.ts'
import { createWorkSchedule, listWorkScheduleViews } from './work-schedules-create.ts'
import { controlWorkSchedule, suspendIneligibleWorkSchedules } from './work-schedules-control.ts'
import { runDueWorkSchedules } from './work-schedules-run.ts'
import type { WorkspaceWorkSchedulesDeps } from './work-schedules-shared.ts'

export class WorkspaceWorkSchedules {
  readonly #deps: WorkspaceWorkSchedulesDeps
  #runChain: Promise<void> = Promise.resolve()

  constructor(deps: WorkspaceWorkSchedulesDeps) {
    this.#deps = deps
  }

  create(request: WorkScheduleCreateRequest): Promise<WorkScheduleView> {
    return createWorkSchedule(this.#deps, request)
  }

  list(): Promise<WorkScheduleView[]> {
    return listWorkScheduleViews(this.#deps)
  }

  control(scheduleId: string, request: WorkScheduleControlRequest): Promise<WorkScheduleView> {
    return controlWorkSchedule(this.#deps, scheduleId, request)
  }

  suspendIneligible(db: LocalDb, state: WorkspaceState): void {
    suspendIneligibleWorkSchedules(this.#deps, db, state)
  }

  async run(db: LocalDb): Promise<void> {
    const run = this.#runChain.then(() => runDueWorkSchedules(this.#deps, db))
    this.#runChain = run.catch(() => undefined)
    await run
  }
}
