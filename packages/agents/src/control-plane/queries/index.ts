/**
 * Barrel of typed Reylo SQL queries for `control-plane`.
 *
 * @module
 */
import deleteAgentWriteFence from './delete_agent_write_fence.sql'
import deleteConsistencyCursor from './delete_consistency_cursor.sql'
import deleteExpiredGrant from './delete_expired_grant.sql'
import deletePurgeConfigVersions from './delete_purge_config_versions.sql'
import deletePurgeCredentialGrants from './delete_purge_credential_grants.sql'
import deletePurgeCredentialRefs from './delete_purge_credential_refs.sql'
import deletePurgeMcpAssignments from './delete_purge_mcp_assignments.sql'
import deletePurgeMcpIntents from './delete_purge_mcp_intents.sql'
import deletePurgeMcpProposals from './delete_purge_mcp_proposals.sql'
import deletePurgeMcpRequests from './delete_purge_mcp_requests.sql'
import deletePurgeUsageIngestion from './delete_purge_usage_ingestion.sql'
import getAgentById from './get_agent_by_id.sql'
import getAgentByObjectName from './get_agent_by_object_name.sql'
import getAgentBySlug from './get_agent_by_slug.sql'
import getAgentObjectStopped from './get_agent_object_stopped.sql'
import getAuditByOpId from './get_audit_by_op_id.sql'
import getConfigVersion from './get_config_version.sql'
import getSetting from './get_setting.sql'
import getUsageFreshness from './get_usage_freshness.sql'
import getUsageIngestion from './get_usage_ingestion.sql'
import insertAgent from './insert_agent.sql'
import insertAgentWriteFence from './insert_agent_write_fence.sql'
import insertPurgeLeaseFence from './insert_purge_lease_fence.sql'
import insertAudit from './insert_audit.sql'
import insertAuditIgnore from './insert_audit_ignore.sql'
import insertCommitMcpFenceAgentAssignment from './insert_commit_mcp_fence_agent_assignment.sql'
import insertConfigVersion from './insert_config_version.sql'
import insertConsistencyCursor from './insert_consistency_cursor.sql'
import insertGrantExpireAudit from './insert_grant_expire_audit.sql'
import insertLifecycleAudit from './insert_lifecycle_audit.sql'
import insertSettingIgnore from './insert_setting_ignore.sql'
import insertSettingUpsert from './insert_setting_upsert.sql'
import insertUsageDailyUpsert from './insert_usage_daily_upsert.sql'
import insertUsageIngestionFence from './insert_usage_ingestion_fence.sql'
import insertUsageIngestionIgnore from './insert_usage_ingestion_ignore.sql'
import listAgentStatuses from './list_agent_statuses.sql'
import listAgents from './list_agents.sql'
import listAgentsAfterCursor from './list_agents_after_cursor.sql'
import listAgentsByPrefix from './list_agents_by_prefix.sql'
import listAgentsDuePurge from './list_agents_due_purge.sql'
import listAgentsForReconcile from './list_agents_for_reconcile.sql'
import listAgentsForReconcileWrap from './list_agents_for_reconcile_wrap.sql'
import listAgentsUnstopped from './list_agents_unstopped.sql'
import listAgentsWrap from './list_agents_wrap.sql'
import listAudit from './list_audit.sql'
import listConfigVersions from './list_config_versions.sql'
import listConsistencyCoverage from './list_consistency_coverage.sql'
import listConsistencyCredentialStatus from './list_consistency_credential_status.sql'
import listConsistencyCursors from './list_consistency_cursors.sql'
import listConsistencyDrift from './list_consistency_drift.sql'
import listConsistencyGrants from './list_consistency_grants.sql'
import listConsistencyStuckPurges from './list_consistency_stuck_purges.sql'
import listDiscoverAgents from './list_discover_agents.sql'
import listUsageByAgent from './list_usage_by_agent.sql'
import listUsageByCredential from './list_usage_by_credential.sql'
import listUsageByDay from './list_usage_by_day.sql'
import listUsageByModel from './list_usage_by_model.sql'
import updateActivateAgent from './update_activate_agent.sql'
import updateAdvanceDesiredVersion from './update_advance_desired_version.sql'
import updateAgentDelete from './update_agent_delete.sql'
import updateAgentPurged from './update_agent_purged.sql'
import updateAgentStatus from './update_agent_status.sql'
import updateConfirmObjectStatus from './update_confirm_object_status.sql'
import updateConsistencyCursor from './update_consistency_cursor.sql'
import updateGrantReferenced from './update_grant_referenced.sql'
import updateGrantUnreferenced from './update_grant_unreferenced.sql'
import updateObjectStopped from './update_object_stopped.sql'
import updatePurgeAttempted from './update_purge_attempted.sql'
import updatePurgeLeaseClaim from './update_purge_lease_claim.sql'
import updatePurgeLeaseRelease from './update_purge_lease_release.sql'
import updatePurgeLeaseRenew from './update_purge_lease_renew.sql'
import updatePurgeStep from './update_purge_step.sql'
import updateRenameAgent from './update_rename_agent.sql'
import updateReportAppliedVersion from './update_report_applied_version.sql'
import updateStopAttempted from './update_stop_attempted.sql'
import updateUsageIngestion from './update_usage_ingestion.sql'

/** Typed SQL queries owned by `control-plane`. */
export const queries = {
  deleteAgentWriteFence,
  deleteConsistencyCursor,
  deleteExpiredGrant,
  deletePurgeConfigVersions,
  deletePurgeCredentialGrants,
  deletePurgeCredentialRefs,
  deletePurgeMcpAssignments,
  deletePurgeMcpIntents,
  deletePurgeMcpProposals,
  deletePurgeMcpRequests,
  deletePurgeUsageIngestion,
  getAgentById,
  getAgentByObjectName,
  getAgentBySlug,
  getAgentObjectStopped,
  getAuditByOpId,
  getConfigVersion,
  getSetting,
  getUsageFreshness,
  getUsageIngestion,
  insertAgent,
  insertAgentWriteFence,
  insertPurgeLeaseFence,
  insertAudit,
  insertAuditIgnore,
  insertCommitMcpFenceAgentAssignment,
  insertConfigVersion,
  insertConsistencyCursor,
  insertGrantExpireAudit,
  insertLifecycleAudit,
  insertSettingIgnore,
  insertSettingUpsert,
  insertUsageDailyUpsert,
  insertUsageIngestionFence,
  insertUsageIngestionIgnore,
  listAgentStatuses,
  listAgents,
  listAgentsAfterCursor,
  listAgentsByPrefix,
  listAgentsDuePurge,
  listAgentsForReconcile,
  listAgentsForReconcileWrap,
  listAgentsUnstopped,
  listAgentsWrap,
  listAudit,
  listConfigVersions,
  listConsistencyCoverage,
  listConsistencyCredentialStatus,
  listConsistencyCursors,
  listConsistencyDrift,
  listConsistencyGrants,
  listConsistencyStuckPurges,
  listDiscoverAgents,
  listUsageByAgent,
  listUsageByCredential,
  listUsageByDay,
  listUsageByModel,
  updateActivateAgent,
  updateAdvanceDesiredVersion,
  updateAgentDelete,
  updateAgentPurged,
  updateAgentStatus,
  updateConfirmObjectStatus,
  updateConsistencyCursor,
  updateGrantReferenced,
  updateGrantUnreferenced,
  updateObjectStopped,
  updatePurgeAttempted,
  updatePurgeLeaseClaim,
  updatePurgeLeaseRelease,
  updatePurgeLeaseRenew,
  updatePurgeStep,
  updateRenameAgent,
  updateReportAppliedVersion,
  updateStopAttempted,
  updateUsageIngestion,
} as const
