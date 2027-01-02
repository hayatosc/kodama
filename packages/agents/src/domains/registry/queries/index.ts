import getMainAgent from './get_main_agent.sql'
import getMainAgentPermission from './get_main_agent_permission.sql'
import insertMainAgentIfAbsent from './insert_main_agent_if_absent.sql'
import updateMainAgent from './update_main_agent.sql'
import insertMainAgentInitial from './insert_main_agent_initial.sql'
import insertMainAgentAudit from './insert_main_agent_audit.sql'
import listCurrentConfigVersionsByAgentIds from './list_current_config_versions_by_agent_ids.sql'
import deleteAgentWriteFence from './delete_agent_write_fence.sql'
import deleteConsistencyCursor from './delete_consistency_cursor.sql'
import deletePurgeConfigVersions from './delete_purge_config_versions.sql'
import deletePurgeCredentialGrants from './delete_purge_credential_grants.sql'
import deletePurgeMcpAssignments from './delete_purge_mcp_assignments.sql'
import deletePurgeMcpIntents from './delete_purge_mcp_intents.sql'
import deletePurgeMcpProposals from './delete_purge_mcp_proposals.sql'
import deletePurgeMcpRequests from './delete_purge_mcp_requests.sql'
import deleteProviderSearchModel from './delete_provider_search_model.sql'
import getWorkspaceByCreateRequestId from './get_workspace_by_create_request_id.sql'
import getWorkspaceById from './get_workspace_by_id.sql'
import listWorksForUsageWrap from './list_works_for_usage_wrap.sql'
import listWorksForUsageAfter from './list_works_for_usage_after.sql'
import updateHandoff from './update_handoff.sql'
import insertHandoff from './insert_handoff.sql'
import listHandoffsBySource from './list_handoffs_by_source.sql'
import listHandoffsBySourceRequests from './list_handoffs_by_source_requests.sql'
import getHandoff from './get_handoff.sql'
import updateWorkReport from './update_work_report.sql'
import updateWorkStatus from './update_work_status.sql'
import updateWorkSubmission from './update_work_submission.sql'
import getWorkByRequest from './get_work_by_request.sql'
import getWorksByIds from './get_works_by_ids.sql'
import getWork from './get_work.sql'
import getWorkOperation from './get_work_operation.sql'
import listPendingWorkOperations from './list_pending_work_operations.sql'
import insertWork from './insert_work.sql'
import finishWorkOperation from './finish_work_operation.sql'
import reserveWorkOperation from './reserve_work_operation.sql'

import updateWorkStatusGuarded from './update_work_status_guarded.sql'
import deleteWork from './delete_work.sql'
import listWorkIdsByAssigneePage from './list_work_ids_by_assignee_page.sql'
import listWorkLinksByWorkspace from './list_work_links_by_workspace.sql'
import insertHandoffClaim from './insert_handoff_claim.sql'
import listOtherActiveWorkspaceNames from './list_other_active_workspace_names.sql'
import insertWorkspace from './insert_workspace.sql'
import listWorkspaces from './list_workspaces.sql'
import listWorkspacesPage from './list_workspaces_page.sql'
import listAgentsByIds from './list_agents_by_ids.sql'
import upsertLateReviewMetrics from './upsert_late_review_metrics.sql'
import upsertReviewRun from './upsert_review_run.sql'
import upsertReviewRunHistory from './upsert_review_run_history.sql'
import upsertWorkspaceProjection from './upsert_workspace_projection.sql'
import deletePurgeUsageIngestion from './delete_purge_usage_ingestion.sql'
import deletePurgeHandoffs from './delete_purge_handoffs.sql'
import getAgentById from './get_agent_by_id.sql'
import getAgentByObjectName from './get_agent_by_object_name.sql'
import getAgentBySlug from './get_agent_by_slug.sql'
import getAgentObjectStopped from './get_agent_object_stopped.sql'
import getAuditByOpId from './get_audit_by_op_id.sql'
import getConfigVersion from './get_config_version.sql'
import getProviderSearchModel from './get_provider_search_model.sql'
import getProviderStatus from './get_provider_status.sql'
import getReviewFindings from './get_review_findings.sql'
import getSetting from './get_setting.sql'
import getUsageFreshness from './get_usage_freshness.sql'
import getUsageIngestion from './get_usage_ingestion.sql'
import insertAgent from './insert_agent.sql'
import insertAgentWriteFence from './insert_agent_write_fence.sql'
import insertProviderSearchModel from './insert_provider_search_model.sql'
import insertProviderWriteFence from './insert_provider_write_fence.sql'
import insertPurgeLeaseFence from './insert_purge_lease_fence.sql'
import insertAudit from './insert_audit.sql'
import insertAuditIgnore from './insert_audit_ignore.sql'
import insertCommitMcpFenceAgentAssignment from './insert_commit_mcp_fence_agent_assignment.sql'
import insertConfigVersion from './insert_config_version.sql'
import insertConsistencyCursor from './insert_consistency_cursor.sql'
import insertLifecycleAudit from './insert_lifecycle_audit.sql'
import insertSettingIgnore from './insert_setting_ignore.sql'
import insertSettingUpsert from './insert_setting_upsert.sql'
import insertUsageDailyUpsert from './insert_usage_daily_upsert.sql'
import insertUsageIngestionFence from './insert_usage_ingestion_fence.sql'
import insertUsageIngestionIgnore from './insert_usage_ingestion_ignore.sql'
import listAgentStatuses from './list_agent_statuses.sql'
import listProviderSearchModels from './list_provider_search_models.sql'
import listReviewRuns from './list_review_runs.sql'
import listAgents from './list_agents.sql'
import listAgentsAfterCursor from './list_agents_after_cursor.sql'
import listAgentsByPrefix from './list_agents_by_prefix.sql'
import listAgentsDuePurge from './list_agents_due_purge.sql'
import listAgentsForReconcile from './list_agents_for_reconcile.sql'
import listAgentsForReconcileWrap from './list_agents_for_reconcile_wrap.sql'
import listAgentsUnstopped from './list_agents_unstopped.sql'
import listAgentsWrap from './list_agents_wrap.sql'
import listAudit from './list_audit.sql'
import listConfigToolsHistory from './list_config_tools_history.sql'
import listInheritedReadAsks from './list_inherited_read_asks.sql'
import listConfigVersions from './list_config_versions.sql'
import listConsistencyCoverage from './list_consistency_coverage.sql'
import listConsistencyCredentialStatus from './list_consistency_credential_status.sql'
import listConsistencyCursors from './list_consistency_cursors.sql'
import listConsistencyDrift from './list_consistency_drift.sql'
import listConsistencyStuckPurges from './list_consistency_stuck_purges.sql'
import listDiscoverAgents from './list_discover_agents.sql'
import listSettingsMigrationCandidates from './list_settings_migration_candidates.sql'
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
import updateObjectStopped from './update_object_stopped.sql'
import updatePurgeAttempted from './update_purge_attempted.sql'
import updatePurgeLeaseClaim from './update_purge_lease_claim.sql'
import updatePurgeLeaseRelease from './update_purge_lease_release.sql'
import updatePurgeLeaseRenew from './update_purge_lease_renew.sql'
import updatePurgeStep from './update_purge_step.sql'
import updateAgentAvatar from './update_agent_avatar.sql'
import updateRenameAgent from './update_rename_agent.sql'
import updateReportAppliedVersion from './update_report_applied_version.sql'
import updateStopAttempted from './update_stop_attempted.sql'
import updateCredentialLastUsed from './update_credential_last_used.sql'
import updateUsageIngestion from './update_usage_ingestion.sql'

export const queries = {
  listCurrentConfigVersionsByAgentIds,
  deleteAgentWriteFence,
  deleteConsistencyCursor,
  deletePurgeConfigVersions,
  deletePurgeCredentialGrants,
  deletePurgeMcpAssignments,
  deletePurgeMcpIntents,
  deletePurgeMcpProposals,
  deletePurgeMcpRequests,
  deleteProviderSearchModel,
  getWorkspaceByCreateRequestId,
  getWorkspaceById,
  listWorksForUsageWrap,
  listWorksForUsageAfter,
  updateHandoff,
  insertHandoff,
  listHandoffsBySource,
  listHandoffsBySourceRequests,
  getHandoff,
  updateWorkStatus,
  updateWorkReport,
  updateWorkSubmission,
  getWorkByRequest,
  getWorksByIds,
  getWork,
  insertWork,
  finishWorkOperation,
  reserveWorkOperation,
  getWorkOperation,
  listPendingWorkOperations,
  updateWorkStatusGuarded,
  deleteWork,
  listWorkIdsByAssigneePage,
  listWorkLinksByWorkspace,
  insertHandoffClaim,
  listOtherActiveWorkspaceNames,
  insertWorkspace,
  listWorkspaces,
  listWorkspacesPage,
  listAgentsByIds,
  upsertLateReviewMetrics,
  upsertReviewRun,
  upsertReviewRunHistory,
  upsertWorkspaceProjection,
  deletePurgeUsageIngestion,
  deletePurgeHandoffs,
  getAgentById,
  getAgentByObjectName,
  getAgentBySlug,
  getAgentObjectStopped,
  getAuditByOpId,
  getConfigVersion,
  getProviderSearchModel,
  getProviderStatus,
  getReviewFindings,
  getSetting,
  getUsageFreshness,
  getUsageIngestion,
  insertAgent,
  insertAgentWriteFence,
  insertProviderSearchModel,
  insertProviderWriteFence,
  insertPurgeLeaseFence,
  insertAudit,
  insertAuditIgnore,
  insertCommitMcpFenceAgentAssignment,
  insertConfigVersion,
  insertConsistencyCursor,
  insertLifecycleAudit,
  insertSettingIgnore,
  insertSettingUpsert,
  insertUsageDailyUpsert,
  insertUsageIngestionFence,
  insertUsageIngestionIgnore,
  listAgentStatuses,
  listProviderSearchModels,
  listReviewRuns,
  listAgents,
  listAgentsAfterCursor,
  listAgentsByPrefix,
  listAgentsDuePurge,
  listAgentsForReconcile,
  listAgentsForReconcileWrap,
  listAgentsUnstopped,
  listAgentsWrap,
  listAudit,
  listConfigToolsHistory,
  listInheritedReadAsks,
  listConfigVersions,
  listConsistencyCoverage,
  listConsistencyCredentialStatus,
  listConsistencyCursors,
  listConsistencyDrift,
  listConsistencyStuckPurges,
  listDiscoverAgents,
  listSettingsMigrationCandidates,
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
  updateObjectStopped,
  updatePurgeAttempted,
  updatePurgeLeaseClaim,
  updatePurgeLeaseRelease,
  updatePurgeLeaseRenew,
  updatePurgeStep,
  updateAgentAvatar,
  updateRenameAgent,
  updateReportAppliedVersion,
  updateStopAttempted,
  updateCredentialLastUsed,
  updateUsageIngestion,
  getMainAgent,
  getMainAgentPermission,
  insertMainAgentIfAbsent,
  updateMainAgent,
  insertMainAgentInitial,
  insertMainAgentAudit,
} as const
