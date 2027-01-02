import { command, query } from '$app/server'
import { WorkScheduleCreateSchema, WorkStartSchema } from '@kodama/agents/protocol'
import * as v from 'valibot'
import { attempt, RequestId, WorkspaceId, service } from './remote-common.js'

export const workspaceWorks = query(
  v.object({ workspaceId: WorkspaceId }),
  async ({ workspaceId }) => attempt(() => service().listWorks(workspaceId)),
)

export const workProgress = query(
  v.object({
    workspaceId: WorkspaceId,
    workId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  }),
  async ({ workspaceId, workId }) => attempt(() => service().workProgress(workspaceId, workId)),
)

export const workSchedules = query(
  v.object({ workspaceId: WorkspaceId }),
  async ({ workspaceId }) => attempt(() => service().listWorkSchedules(workspaceId)),
)

export const createWorkSchedule = command(WorkScheduleCreateSchema, async (input) =>
  attempt(() => service().createWorkSchedule(input)),
)

export const controlWorkSchedule = command(
  v.object({
    workspaceId: WorkspaceId,
    scheduleId: v.pipe(v.string(), v.minLength(1)),
    requestId: RequestId,
    action: v.picklist(['pause', 'resume', 'cancel']),
  }),
  async ({ workspaceId, scheduleId, requestId, action }) =>
    attempt(() => service().controlWorkSchedule(workspaceId, scheduleId, { requestId, action })),
)

export const startWork = command(WorkStartSchema, async (input) =>
  attempt(() => service().startWork(input)),
)

const WorkKey = v.object({
  workspaceId: WorkspaceId,
  workId: v.pipe(v.string(), v.minLength(1)),
  requestId: RequestId,
})

export const followUpWork = command(
  v.object({
    workspaceId: WorkspaceId,
    workId: v.pipe(v.string(), v.minLength(1)),
    requestId: RequestId,
    content: v.pipe(v.string(), v.minLength(1), v.maxLength(16_000)),
    mode: v.picklist(['followUp', 'steer']),
  }),
  async ({ workspaceId, workId, ...request }) =>
    attempt(() => service().followUpWork(workspaceId, workId, request)),
)

export const pauseWork = command(WorkKey, async ({ workspaceId, workId, requestId }) =>
  attempt(() => service().pauseWork(workspaceId, workId, { requestId })),
)
export const resumeWork = command(WorkKey, async ({ workspaceId, workId, requestId }) =>
  attempt(() => service().resumeWork(workspaceId, workId, { requestId })),
)
export const stopWork = command(WorkKey, async ({ workspaceId, workId, requestId }) =>
  attempt(() => service().stopWork(workspaceId, workId, { requestId })),
)
export const retryWork = command(WorkKey, async ({ workspaceId, workId, requestId }) =>
  attempt(() => service().retryWork(workspaceId, workId, { requestId })),
)
export const resolveWorkApproval = command(
  v.object({
    workspaceId: WorkspaceId,
    workId: v.pipe(v.string(), v.minLength(1)),
    requestId: RequestId,
    approvalId: v.pipe(v.string(), v.minLength(1)),
    decision: v.picklist(['approve', 'deny']),
    note: v.optional(v.string()),
  }),
  async ({ workspaceId, workId, ...request }) =>
    attempt(() => service().resolveWorkApproval(workspaceId, workId, request)),
)
export const answerWork = command(
  v.object({
    workspaceId: WorkspaceId,
    workId: v.pipe(v.string(), v.minLength(1)),
    requestId: RequestId,
    approvalId: v.pipe(v.string(), v.minLength(1)),
    selected: v.optional(v.array(v.number())),
  }),
  async ({ workspaceId, workId, ...request }) =>
    attempt(() => service().answerWork(workspaceId, workId, request)),
)
