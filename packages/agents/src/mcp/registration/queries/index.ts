import deleteMcpAssignmentsByServer from './delete_mcp_assignments_by_server.sql'
import deleteMcpServer from './delete_mcp_server.sql'
import deleteMcpServerAssignments from './delete_mcp_server_assignments.sql'
import deleteMcpServerClients from './delete_mcp_server_clients.sql'
import deleteMcpServerGrants from './delete_mcp_server_grants.sql'
import deleteMcpServerProposals from './delete_mcp_server_proposals.sql'
import deleteMcpServerSecrets from './delete_mcp_server_secrets.sql'
import deleteMcpServerTools from './delete_mcp_server_tools.sql'
import deleteMcpServerTransactions from './delete_mcp_server_transactions.sql'
import deleteUnassignedMcpGrants from './delete_unassigned_mcp_grants.sql'
import getActiveWorkingAgent from './get_active_working_agent.sql'
import getMcpAssignment from './get_mcp_assignment.sql'
import getMcpCompletedOauthForRequest from './get_mcp_completed_oauth_for_request.sql'
import getMcpCredentialNotice from './get_mcp_credential_notice.sql'
import getMcpDefinition from './get_mcp_definition.sql'
import getMcpGrantedCredential from './get_mcp_granted_credential.sql'
import getMcpIntent from './get_mcp_intent.sql'
import getMcpProposal from './get_mcp_proposal.sql'
import getMcpRequestById from './get_mcp_request_by_id.sql'
import getMcpRequestBySourceId from './get_mcp_request_by_source_id.sql'
import getMcpRequestLatestCreated from './get_mcp_request_latest_created.sql'
import getMcpRequestLatestEntry from './get_mcp_request_latest_entry.sql'
import getMcpServerByEndpoint from './get_mcp_server_by_endpoint.sql'
import getMcpServerById from './get_mcp_server_by_id.sql'
import getMcpToolById from './get_mcp_tool_by_id.sql'
import getWorkingAgent from './get_working_agent.sql'
import insertCommitMcpAgentVersion from './insert_commit_mcp_agent_version.sql'
import insertCommitMcpAssign from './insert_commit_mcp_assign.sql'
import insertCommitMcpDetached from './insert_commit_mcp_detached.sql'
import insertCommitMcpIntent from './insert_commit_mcp_intent.sql'
import insertCommitMcpProposal from './insert_commit_mcp_proposal.sql'
import insertCommitMcpServerRevision from './insert_commit_mcp_server_revision.sql'
import insertCommitMcpServerState from './insert_commit_mcp_server_state.sql'
import insertCommitMcpSyncPolicy from './insert_commit_mcp_sync_policy.sql'
import insertCommitMcpTransition from './insert_commit_mcp_transition.sql'
import insertMcpAssignment from './insert_mcp_assignment.sql'
import insertMcpCatalogNoticeCursor from './insert_mcp_catalog_notice_cursor.sql'
import insertMcpCommit from './insert_mcp_commit.sql'
import insertMcpDefinitionIgnore from './insert_mcp_definition_ignore.sql'
import insertMcpIntentIgnore from './insert_mcp_intent_ignore.sql'
import insertMcpProposal from './insert_mcp_proposal.sql'
import insertMcpRequest from './insert_mcp_request.sql'
import insertMcpRevocationCursor from './insert_mcp_revocation_cursor.sql'
import insertMcpServer from './insert_mcp_server.sql'
import insertMcpToolUpsert from './insert_mcp_tool_upsert.sql'
import listMcpAssignmentAgentIds from './list_mcp_assignment_agent_ids.sql'
import listMcpCatalogNotices from './list_mcp_catalog_notices.sql'
import listMcpCatalogRecipientPage from './list_mcp_catalog_recipient_page.sql'
import listMcpConfigUsers from './list_mcp_config_users.sql'
import listMcpNoticeRecipients from './list_mcp_notice_recipients.sql'
import listMcpRevocationRecipients from './list_mcp_revocation_recipients.sql'
import listMcpServers from './list_mcp_servers.sql'
import listMcpServersByName from './list_mcp_servers_by_name.sql'
import listMcpToolNames from './list_mcp_tool_names.sql'
import listMcpToolsByServer from './list_mcp_tools_by_server.sql'
import listMcpToolsPresent from './list_mcp_tools_present.sql'
import listTerminalMcpRequests from './list_terminal_mcp_requests.sql'
import listUnnotifiedMcpRequests from './list_unnotified_mcp_requests.sql'
import updateConsumeMcpIntent from './update_consume_mcp_intent.sql'
import updateDisableMcpServer from './update_disable_mcp_server.sql'
import updateFailExpiredMcpRequests from './update_fail_expired_mcp_requests.sql'
import updateFailMcpServerRequests from './update_fail_mcp_server_requests.sql'
import updateMarkMcpRequestNotified from './update_mark_mcp_request_notified.sql'
import updateMarkMcpServerStale from './update_mark_mcp_server_stale.sql'
import updateMarkMcpToolsAbsent from './update_mark_mcp_tools_absent.sql'
import updateInvalidMcpAttachment from './update_invalid_mcp_attachment.sql'
import updateMcpDeliveryAttempt from './update_mcp_delivery_attempt.sql'
import updateMcpRequestAwaitingOwnerAuth from './update_mcp_request_awaiting_owner_auth.sql'
import updateMcpRequestDiscovered from './update_mcp_request_discovered.sql'
import updateMcpRequestReady from './update_mcp_request_ready.sql'
import updateMcpServer from './update_mcp_server.sql'
import updateMcpServerSyncPolicy from './update_mcp_server_sync_policy.sql'
import updatePublishMcpServer from './update_publish_mcp_server.sql'
import updateRecordMcpInspectionError from './update_record_mcp_inspection_error.sql'

export const queries = {
  deleteMcpAssignmentsByServer,
  deleteMcpServer,
  deleteMcpServerAssignments,
  deleteMcpServerClients,
  deleteMcpServerGrants,
  deleteMcpServerProposals,
  deleteMcpServerSecrets,
  deleteMcpServerTools,
  deleteMcpServerTransactions,
  deleteUnassignedMcpGrants,
  getActiveWorkingAgent,
  getMcpAssignment,
  getMcpCompletedOauthForRequest,
  getMcpCredentialNotice,
  getMcpDefinition,
  getMcpGrantedCredential,
  getMcpIntent,
  getMcpProposal,
  getMcpRequestById,
  getMcpRequestBySourceId,
  getMcpRequestLatestCreated,
  getMcpRequestLatestEntry,
  getMcpServerByEndpoint,
  getMcpServerById,
  getMcpToolById,
  getWorkingAgent,
  insertCommitMcpAgentVersion,
  insertCommitMcpAssign,
  insertCommitMcpDetached,
  insertCommitMcpIntent,
  insertCommitMcpProposal,
  insertCommitMcpServerRevision,
  insertCommitMcpServerState,
  insertCommitMcpSyncPolicy,
  insertCommitMcpTransition,
  insertMcpAssignment,
  insertMcpCatalogNoticeCursor,
  insertMcpCommit,
  insertMcpDefinitionIgnore,
  insertMcpIntentIgnore,
  insertMcpProposal,
  insertMcpRequest,
  insertMcpRevocationCursor,
  insertMcpServer,
  insertMcpToolUpsert,
  listMcpAssignmentAgentIds,
  listMcpCatalogNotices,
  listMcpCatalogRecipientPage,
  listMcpConfigUsers,
  listMcpNoticeRecipients,
  listMcpRevocationRecipients,
  listMcpServers,
  listMcpServersByName,
  listMcpToolNames,
  listMcpToolsByServer,
  listMcpToolsPresent,
  listTerminalMcpRequests,
  listUnnotifiedMcpRequests,
  updateConsumeMcpIntent,
  updateDisableMcpServer,
  updateFailExpiredMcpRequests,
  updateFailMcpServerRequests,
  updateMarkMcpRequestNotified,
  updateMarkMcpServerStale,
  updateMarkMcpToolsAbsent,
  updateInvalidMcpAttachment,
  updateMcpDeliveryAttempt,
  updateMcpRequestAwaitingOwnerAuth,
  updateMcpRequestDiscovered,
  updateMcpRequestReady,
  updateMcpServer,
  updateMcpServerSyncPolicy,
  updatePublishMcpServer,
  updateRecordMcpInspectionError,
} as const
