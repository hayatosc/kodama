export type { PermissionDeps } from './wrap.ts'
export { wrapToolWithPermissions, wrapToolsWithPermissions } from './wrap.ts'
export {
  approvedBinding,
  approvedSelection,
  consumeMutationApproval,
  mutationApprovalId,
  mutationResume,
} from './state.ts'
export { classifyToolRisk } from './risk.ts'
export type { ToolRisk } from './risk.ts'
export {
  approvedAgentOverrides,
  assertExecutionPermission,
  currentToolTrace,
} from './execution-context.ts'
