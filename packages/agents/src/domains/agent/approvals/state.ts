import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import type { MutationResume } from './approval-resume.ts'

const approvedBindings = new WeakMap<ToolExecutionApi, string>()
const selections = new WeakMap<ToolExecutionApi, { approvalId: string; indices: number[] }>()
export function approvedSelection(api: ToolExecutionApi) {
  return selections.get(api)
}
const mutationApprovals = new WeakMap<ToolExecutionApi, { id: string; consume: () => void }>()

const mutationResumes = new WeakMap<ToolExecutionApi, MutationResume>()

export function mutationResume(api: ToolExecutionApi) {
  return mutationResumes.get(api)
}

export function scheduleMutation(tool: string): boolean {
  return ['schedule_task', 'update_scheduled_task', 'cancel_scheduled_task'].includes(tool)
}

export function mutationApprovalId(api: ToolExecutionApi) {
  return mutationApprovals.get(api)?.id
}

export function consumeMutationApproval(api: ToolExecutionApi): void {
  mutationApprovals.get(api)?.consume()
}

export function approvedBinding(api: ToolExecutionApi): string | undefined {
  return approvedBindings.get(api)
}

export function recordApprovedBinding(api: ToolExecutionApi, binding: string): void {
  approvedBindings.set(api, binding)
}

export function recordApprovedSelection(
  api: ToolExecutionApi,
  selection: { approvalId: string; indices: number[] },
): void {
  selections.set(api, selection)
}

export function recordMutationApproval(
  api: ToolExecutionApi,
  approval: { id: string; consume: () => void },
): void {
  mutationApprovals.set(api, approval)
}

export function recordMutationResume(api: ToolExecutionApi, resume: MutationResume): void {
  mutationResumes.set(api, resume)
}
