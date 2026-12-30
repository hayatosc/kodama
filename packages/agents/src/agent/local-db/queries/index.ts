import markWorkspaceFileReady from './mark_workspace_file_ready.sql'
import insertWorkspaceFile from './insert_workspace_file.sql'
import getWorkspaceFile from './get_workspace_file.sql'
import getWorkspaceFileByRequest from './get_workspace_file_by_request.sql'
import listWorkspaceFiles from './list_workspace_files.sql'
import listWorkspaceFilesByWork from './list_workspace_files_by_work.sql'
import updateWorkspaceFileState from './update_workspace_file_state.sql'
import claimWorkspaceFileState from './claim_workspace_file_state.sql'
import deleteWorkspaceFile from './delete_workspace_file.sql'
import purgeWorkspaceFile from './purge_workspace_file.sql'
import listWorkspaceFileCleanup from './list_workspace_file_cleanup.sql'
import getWorkspaceFileCleanupBounds from './get_workspace_file_cleanup_bounds.sql'
import cancelOptionalTurnsWithoutPrimary from './cancel_optional_turns_without_primary.sql'
import cancelPendingOptionalWorkspaceTurnsForMessage from './cancel_pending_optional_workspace_turns_for_message.sql'
import listPlanningWorkspaceRoutes from './list_planning_workspace_routes.sql'
import listPendingWorkspaceRoutes from './list_pending_workspace_routes.sql'
import claimWorkspaceRoute from './claim_workspace_route.sql'
import latestOperatorWorkspaceSeq from './latest_operator_workspace_seq.sql'
import listSelectingWorkspaceRoutes from './list_selecting_workspace_routes.sql'
import cancelSelectingWorkspaceRoutes from './cancel_selecting_workspace_routes.sql'
import cancelWorkspaceRoute from './cancel_workspace_route.sql'
import planWorkspaceRoute from './plan_workspace_route.sql'
import getWorkspaceRoute from './get_workspace_route.sql'
import insertWorkspaceRoute from './insert_workspace_route.sql'
import cancelPendingOptionalWorkspaceTurns from './cancel_pending_optional_workspace_turns.sql'
import declineWorkspaceTurn from './decline_workspace_turn.sql'
import bumpWorkspaceMembership from './bump_workspace_membership.sql'
import updateWorkspaceMemberParticipation from './update_workspace_member_participation.sql'
import setWorkspaceTurnPartial from './set_workspace_turn_partial.sql'
import clearWorkspaceTurnPartial from './clear_workspace_turn_partial.sql'
import bumpWorkspaceRevision from './bump_workspace_revision.sql'
import getWorkspaceProjectionStats from './get_workspace_projection_stats.sql'
import recoverRunningWorkspaceTurns from './recover_running_workspace_turns.sql'
import startWorkspaceTurn from './start_workspace_turn.sql'
import listWorkspaceMessagesUpTo from './list_workspace_messages_up_to.sql'
import listWorkspaceMessagesAfter from './list_workspace_messages_after.sql'
import markWorkspaceExtractionPending from './mark_workspace_extraction_pending.sql'
import getWorkspaceExtraction from './get_workspace_extraction.sql'
import setWorkspaceExtractionEnqueued from './set_workspace_extraction_enqueued.sql'
import rewindWorkspaceExtraction from './rewind_workspace_extraction.sql'
import extendWorkspaceExtractionPending from './extend_workspace_extraction_pending.sql'
import listWorkspaceMessageMeta from './list_workspace_message_meta.sql'
import listWorkspaceActiveTurns from './list_workspace_active_turns.sql'
import failWorkspaceTurn from './fail_workspace_turn.sql'
import completeWorkspaceTurn from './complete_workspace_turn.sql'
import clearWorkspaceProjectionPending from './clear_workspace_projection_pending.sql'
import deleteArtifact from './delete_artifact.sql'
import deleteWorkspaceMemberRollbacks from './delete_workspace_member_rollbacks.sql'
import deleteWorkspaceMembers from './delete_workspace_members.sql'
import getWorkspace from './get_workspace.sql'
import getWorkspaceProjectionPending from './get_workspace_projection_pending.sql'
import getWorkspaceRequest from './get_workspace_request.sql'
import insertWorkspace from './insert_workspace.sql'
import insertWorkspaceMember from './insert_workspace_member.sql'
import insertWorkspaceRequest from './insert_workspace_request.sql'
import listWorkspaceMembers from './list_workspace_members.sql'
import updateWorkspace from './update_workspace.sql'
import updateWorkspaceStatus from './update_workspace_status.sql'
import deleteBackgroundRetainedBefore from './delete_background_retained_before.sql'
import deleteExpiredUsage from './delete_expired_usage.sql'
import deleteMemoryJobsByIds from './delete_memory_jobs_by_ids.sql'
import deleteOrphanPiRecordIdsDocuments from './delete_orphan_pi_record_ids_documents.sql'
import deleteOrphanPiRecordIdsTasks from './delete_orphan_pi_record_ids_tasks.sql'
import deletePiEntriesBetween from './delete_pi_entries_between.sql'
import deletePiRecordIdsEntries from './delete_pi_record_ids_entries.sql'
import deletePrunedPiDocumentRevisions from './delete_pruned_pi_document_revisions.sql'
import deletePrunedPiDocuments from './delete_pruned_pi_documents.sql'
import deletePrunedPiTasks from './delete_pruned_pi_tasks.sql'
import deleteRetainInbox from './delete_retain_inbox.sql'
import deleteRetainNotifications from './delete_retain_notifications.sql'
import deleteRetainScheduledOccurrences from './delete_retain_scheduled_occurrences.sql'
import deleteTrimKnownUrls from './delete_trim_known_urls.sql'
import getActiveFollowupTasksCount from './get_active_followup_tasks_count.sql'
import getAlwaysLoaded from './get_always_loaded.sql'
import getApprovedCallNullDigest from './get_approved_call_null_digest.sql'
import getApprovedCallWithDigest from './get_approved_call_with_digest.sql'
import getDeniedCall from './get_denied_call.sql'
import getBackgroundRetained from './get_background_retained.sql'
import getArtifactDeletion from './get_artifact_deletion.sql'
import getArtifactById from './get_artifact_by_id.sql'
import getArtifactCleanupBounds from './get_artifact_cleanup_bounds.sql'
import getContactReceipt from './get_contact_receipt.sql'
import getContactRequestById from './get_contact_request_by_id.sql'
import getContactRequestBySourceTask from './get_contact_request_by_source_task.sql'
import getDeferredCallById from './get_deferred_call_by_id.sql'
import getDeferredCallByInput from './get_deferred_call_by_input.sql'
import getDeferredCallBySourceTask from './get_deferred_call_by_source_task.sql'
import getDueMemoryJob from './get_due_memory_job.sql'
import getExternalData from './get_external_data.sql'
import getInboxByRequestId from './get_inbox_by_request_id.sql'
import getKnownUrl from './get_known_url.sql'
import getLatestOutboxNotification from './get_latest_outbox_notification.sql'
import getLatestPiHead from './get_latest_pi_head.sql'
import getLiveNotificationSeq from './get_live_notification_seq.sql'
import getMemoryJobById from './get_memory_job_by_id.sql'
import getNextActiveTaskDue from './get_next_active_task_due.sql'
import getNextContactWake from './get_next_contact_wake.sql'
import getNextMemoryJobDue from './get_next_memory_job_due.sql'
import getNextNotificationExpiry from './get_next_notification_expiry.sql'
import getNextOutboxWake from './get_next_outbox_wake.sql'
import getNextPendingOccurrenceRetry from './get_next_pending_occurrence_retry.sql'
import getNextQueuedInbox from './get_next_queued_inbox.sql'
import getNextSettledInbox from './get_next_settled_inbox.sql'
import getNotificationBySource from './get_notification_by_source.sql'
import getOpenScheduledTasksCount from './get_open_scheduled_tasks_count.sql'
import getOutboxReceipt from './get_outbox_receipt.sql'
import getPendingContactsCount from './get_pending_contacts_count.sql'
import getPiConversationsCount from './get_pi_conversations_count.sql'
import getPrunablePiEntry from './get_prunable_pi_entry.sql'
import getPrunedThrough from './get_pruned_through.sql'
import getRememberClaim from './get_remember_claim.sql'
import getRememberTurn from './get_remember_turn.sql'
import getReservedInboxMarker from './get_reserved_inbox_marker.sql'
import getRunningMemoryJob from './get_running_memory_job.sql'
import getScheduledTaskById from './get_scheduled_task_by_id.sql'
import getScheduledTaskBySourceTask from './get_scheduled_task_by_source_task.sql'
import getStarvedMemoryJob from './get_starved_memory_job.sql'
import getUnfinishedOccurrenceIdByTask from './get_unfinished_occurrence_id_by_task.sql'
import getUnfinishedPruneRun from './get_unfinished_prune_run.sql'
import getUnfinishedUsageThrough from './get_unfinished_usage_through.sql'
import getUnreadNotificationCount from './get_unread_notification_count.sql'
import getUsageBySeq from './get_usage_by_seq.sql'
import insertAlwaysLoadedUpsert from './insert_always_loaded_upsert.sql'
import insertBackgroundRetainedUpsert from './insert_background_retained_upsert.sql'
import insertArtifact from './insert_artifact.sql'
import insertContactReceipt from './insert_contact_receipt.sql'
import insertContactRequest from './insert_contact_request.sql'
import insertDeferredCall from './insert_deferred_call.sql'
import insertExternalData from './insert_external_data.sql'
import insertInboxEvent from './insert_inbox_event.sql'
import insertKnownUrlUpsert from './insert_known_url_upsert.sql'
import insertLocalTasksUpsert from './insert_local_tasks_upsert.sql'
import insertMemoryJob from './insert_memory_job.sql'
import insertNotification from './insert_notification.sql'
import insertOutboxReceipt from './insert_outbox_receipt.sql'
import insertPruneRun from './insert_prune_run.sql'
import insertRememberClaim from './insert_remember_claim.sql'
import insertRememberTurnUpsert from './insert_remember_turn_upsert.sql'
import insertScheduledOccurrence from './insert_scheduled_occurrence.sql'
import insertScheduledTask from './insert_scheduled_task.sql'
import insertUsage from './insert_usage.sql'
import listBackgroundRetained from './list_background_retained.sql'
import listActionableContacts from './list_actionable_contacts.sql'
import listArtifactCleanupRows from './list_artifact_cleanup_rows.sql'
import listContactRequests from './list_contact_requests.sql'
import listDeferredCalls from './list_deferred_calls.sql'
import listDuePendingOutbox from './list_due_pending_outbox.sql'
import listDueScheduledTasks from './list_due_scheduled_tasks.sql'
import listLatestOccurrencesByTask from './list_latest_occurrences_by_task.sql'
import listMcpDeferredCandidates from './list_mcp_deferred_candidates.sql'
import listNotifications from './list_notifications.sql'
import listPendingContactReceipts from './list_pending_contact_receipts.sql'
import listPendingContacts from './list_pending_contacts.sql'
import listPendingApprovalPage from './list_pending_approval_page.sql'
import alignApprovalInbox from './align_approval_inbox.sql'
import listPendingDeferredCalls from './list_pending_deferred_calls.sql'
import listPendingInboxEvents from './list_pending_inbox_events.sql'
import listPendingOccurrences from './list_pending_occurrences.sql'
import listPiEntriesBetween from './list_pi_entries_between.sql'
import listPiEntriesRange from './list_pi_entries_range.sql'
import listReadyArtifacts from './list_ready_artifacts.sql'
import listRecentArtifacts from './list_recent_artifacts.sql'
import listRecentOutboxSummaries from './list_recent_outbox_summaries.sql'
import listRecentDecisions from './list_recent_decisions.sql'
import listReservedInboxRows from './list_reserved_inbox_rows.sql'
import listContinuationSources from './list_continuation_sources.sql'
import listScheduledTasks from './list_scheduled_tasks.sql'
import listSettledMemoryJobsBefore from './list_settled_memory_jobs_before.sql'
import listUsageSince from './list_usage_since.sql'
import updateAcceptContact from './update_accept_contact.sql'
import updateAcceptOccurrence from './update_accept_occurrence.sql'
import updateAcknowledgeContactReceipt from './update_acknowledge_contact_receipt.sql'
import updateAcknowledgeUsage from './update_acknowledge_usage.sql'
import updateAdvanceScheduledTaskCursor from './update_advance_scheduled_task_cursor.sql'
import updateCancelScheduledTask from './update_cancel_scheduled_task.sql'
import updateConsumeDeferredCall from './update_consume_deferred_call.sql'
import updateContactReceiptSubmission from './update_contact_receipt_submission.sql'
import updateDecideDeferredCall from './update_decide_deferred_call.sql'
import updateDeclineMemoryJobsOfAgent from './update_decline_memory_jobs_of_agent.sql'
import updateDeferContact from './update_defer_contact.sql'
import updateDeferInboxBatch from './update_defer_inbox_batch.sql'
import updateDeferOccurrence from './update_defer_occurrence.sql'
import updateDeletingArtifact from './update_deleting_artifact.sql'
import updateDispatchCoalescedOutbox from './update_dispatch_coalesced_outbox.sql'
import updateDispatchSingleOutbox from './update_dispatch_single_outbox.sql'
import updateExpireContactReceipts from './update_expire_contact_receipts.sql'
import updateExpireContactRequests from './update_expire_contact_requests.sql'
import updateExpireDeferredCalls from './update_expire_deferred_calls.sql'
import updateExpireDeferredCallsByIds from './update_expire_deferred_calls_by_ids.sql'
import updateFailInboxEvent from './update_fail_inbox_event.sql'
import updateFinishContactAck from './update_finish_contact_ack.sql'
import updateFinishScheduledTask from './update_finish_scheduled_task.sql'
import updateFinishUsage from './update_finish_usage.sql'
import updateFlushPendingOutbox from './update_flush_pending_outbox.sql'
import updateInterruptUsage from './update_interrupt_usage.sql'
import updateMarkAllNotificationsRead from './update_mark_all_notifications_read.sql'
import updateMarkInboxAdmitted from './update_mark_inbox_admitted.sql'
import updateMarkMemoryChecked from './update_mark_memory_checked.sql'
import updateMarkNotificationRead from './update_mark_notification_read.sql'
import updateMarkOccurrenceAdmissionStarted from './update_mark_occurrence_admission_started.sql'
import updatePruneRun from './update_prune_run.sql'
import updateReadyArtifact from './update_ready_artifact.sql'
import updateTrashedArtifact from './update_trashed_artifact.sql'
import restoreArtifact from './restore_artifact.sql'
import updateRekeyScheduledOccurrence from './update_rekey_scheduled_occurrence.sql'
import updateReopenMemoryJob from './update_reopen_memory_job.sql'
import updateReserveInboxBatch from './update_reserve_inbox_batch.sql'
import updateRetryContact from './update_retry_contact.sql'
import updateReseedScheduledTask from './update_reseed_scheduled_task.sql'
import updateRetryInboxEvent from './update_retry_inbox_event.sql'
import updateRetryMemoryJob from './update_retry_memory_job.sql'
import updateRetryOccurrence from './update_retry_occurrence.sql'
import updateScheduledTask from './update_scheduled_task.sql'
import updateSettleContact from './update_settle_contact.sql'
import updateSettleContactReceipt from './update_settle_contact_receipt.sql'
import updateSettleInboxEvents from './update_settle_inbox_events.sql'
import updateSettleMemoryJob from './update_settle_memory_job.sql'
import updateSettleOccurrence from './update_settle_occurrence.sql'
import updateStartMemoryJob from './update_start_memory_job.sql'
import updateSuppressOutboxBySeqs from './update_suppress_outbox_by_seqs.sql'
import updateUsageCredential from './update_usage_credential.sql'
import cancelWorkspaceTurns from './cancel_workspace_turns.sql'
import cancelWorkspaceTurnsForAgents from './cancel_workspace_turns_for_agents.sql'
import getWorkspaceMessageByRequest from './get_workspace_message_by_request.sql'
import getWorkspaceWorkReportMessage from './get_workspace_work_report_message.sql'
import getWorkspaceMessageById from './get_workspace_message_by_id.sql'
import insertWorkspaceMessage from './insert_workspace_message.sql'
import listWorkspaceMessages from './list_workspace_messages.sql'
import insertWorkspaceTurn from './insert_workspace_turn.sql'
import getWorkspaceTurnById from './get_workspace_turn_by_id.sql'
import listWorkspaceTurnsByMessage from './list_workspace_turns_by_message.sql'
import listWorkspaceTurnsForMessages from './list_workspace_turns_for_messages.sql'
import listWorkspaceTurns from './list_workspace_turns.sql'
import getLatestWorkspaceTurn from './get_latest_workspace_turn.sql'
import insertWorkspaceRequestResult from './insert_workspace_request_result.sql'
import getWorkspaceRead from './get_workspace_read.sql'
import getLatestWorkspaceSeq from './get_latest_workspace_seq.sql'
import upsertWorkspaceRead from './upsert_workspace_read.sql'
import listWorkspaceWorkLinks from './list_workspace_work_links.sql'
import upsertWorkspaceWorkLink from './upsert_workspace_work_link.sql'
import cancelWorkspaceTurn from './cancel_workspace_turn.sql'
import listWorkspaceMessagesBefore from './list_workspace_messages_before.sql'

import insertWorkSchedule from './insert_work_schedule.sql'
import getWorkSchedule from './get_work_schedule.sql'
import getWorkScheduleByRequest from './get_work_schedule_by_request.sql'
import listWorkSchedules from './list_work_schedules.sql'
import listDueWorkSchedules from './list_due_work_schedules.sql'
import updateWorkSchedule from './update_work_schedule.sql'
import getWorkScheduleOccurrenceByDue from './get_work_schedule_occurrence_by_due.sql'
import getWorkScheduleOccurrence from './get_work_schedule_occurrence.sql'
import insertWorkScheduleOccurrence from './insert_work_schedule_occurrence.sql'
import updateWorkScheduleOccurrence from './update_work_schedule_occurrence.sql'
import insertWorkScheduleCommand from './insert_work_schedule_command.sql'
import getWorkScheduleCommand from './get_work_schedule_command.sql'
export const queries = {
  cancelOptionalTurnsWithoutPrimary,
  cancelPendingOptionalWorkspaceTurnsForMessage,
  listPlanningWorkspaceRoutes,
  listPendingWorkspaceRoutes,
  claimWorkspaceRoute,
  latestOperatorWorkspaceSeq,
  listSelectingWorkspaceRoutes,
  cancelSelectingWorkspaceRoutes,
  cancelWorkspaceRoute,
  planWorkspaceRoute,
  getWorkspaceRoute,
  insertWorkspaceRoute,
  cancelPendingOptionalWorkspaceTurns,
  declineWorkspaceTurn,
  bumpWorkspaceMembership,
  updateWorkspaceMemberParticipation,
  setWorkspaceTurnPartial,
  clearWorkspaceTurnPartial,
  bumpWorkspaceRevision,
  getWorkspaceProjectionStats,
  recoverRunningWorkspaceTurns,
  startWorkspaceTurn,
  listWorkspaceMessagesUpTo,
  listWorkspaceMessagesAfter,
  markWorkspaceExtractionPending,
  getWorkspaceExtraction,
  setWorkspaceExtractionEnqueued,
  rewindWorkspaceExtraction,
  extendWorkspaceExtractionPending,
  listWorkspaceMessageMeta,
  listWorkspaceActiveTurns,
  failWorkspaceTurn,
  completeWorkspaceTurn,
  listWorkspaceMessagesBefore,
  cancelWorkspaceTurn,
  upsertWorkspaceRead,
  listWorkspaceWorkLinks,
  upsertWorkspaceWorkLink,
  getLatestWorkspaceSeq,
  getWorkspaceRead,
  insertWorkspaceRequestResult,
  getLatestWorkspaceTurn,
  listWorkspaceTurns,
  listWorkspaceTurnsForMessages,
  listWorkspaceTurnsByMessage,
  getWorkspaceTurnById,
  insertWorkspaceTurn,
  listWorkspaceMessages,
  insertWorkspaceMessage,
  getWorkspaceMessageById,
  getWorkspaceMessageByRequest,
  getWorkspaceWorkReportMessage,
  cancelWorkspaceTurns,
  cancelWorkspaceTurnsForAgents,
  clearWorkspaceProjectionPending,
  deleteArtifact,
  deleteWorkspaceMemberRollbacks,
  deleteWorkspaceMembers,
  getWorkspace,
  getWorkspaceProjectionPending,
  getWorkspaceRequest,
  insertWorkspace,
  insertWorkspaceMember,
  insertWorkspaceRequest,
  listWorkspaceMembers,
  updateWorkspace,
  updateWorkspaceStatus,
  deleteBackgroundRetainedBefore,
  deleteExpiredUsage,
  deleteMemoryJobsByIds,
  deleteOrphanPiRecordIdsDocuments,
  deleteOrphanPiRecordIdsTasks,
  deletePiEntriesBetween,
  deletePiRecordIdsEntries,
  deletePrunedPiDocumentRevisions,
  deletePrunedPiDocuments,
  deletePrunedPiTasks,
  deleteRetainInbox,
  deleteRetainNotifications,
  deleteRetainScheduledOccurrences,
  deleteTrimKnownUrls,
  getActiveFollowupTasksCount,
  getAlwaysLoaded,
  getApprovedCallNullDigest,
  getApprovedCallWithDigest,
  getDeniedCall,
  getBackgroundRetained,
  getArtifactById,
  getArtifactDeletion,
  getArtifactCleanupBounds,
  getContactReceipt,
  getContactRequestById,
  getContactRequestBySourceTask,
  getDeferredCallById,
  getDeferredCallByInput,
  getDeferredCallBySourceTask,
  getDueMemoryJob,
  getExternalData,
  getInboxByRequestId,
  getKnownUrl,
  getLatestOutboxNotification,
  getLatestPiHead,
  getLiveNotificationSeq,
  getMemoryJobById,
  getNextActiveTaskDue,
  getNextContactWake,
  getNextMemoryJobDue,
  getNextNotificationExpiry,
  getNextOutboxWake,
  getNextPendingOccurrenceRetry,
  getNextQueuedInbox,
  getNextSettledInbox,
  getNotificationBySource,
  getOpenScheduledTasksCount,
  getOutboxReceipt,
  getPendingContactsCount,
  getPiConversationsCount,
  getPrunablePiEntry,
  getPrunedThrough,
  getRememberClaim,
  getRememberTurn,
  getReservedInboxMarker,
  getRunningMemoryJob,
  getScheduledTaskById,
  getScheduledTaskBySourceTask,
  getStarvedMemoryJob,
  getUnfinishedOccurrenceIdByTask,
  getUnfinishedPruneRun,
  getUnfinishedUsageThrough,
  getUnreadNotificationCount,
  getUsageBySeq,
  insertAlwaysLoadedUpsert,
  insertBackgroundRetainedUpsert,
  insertArtifact,
  insertContactReceipt,
  insertContactRequest,
  insertDeferredCall,
  insertExternalData,
  insertInboxEvent,
  insertKnownUrlUpsert,
  insertLocalTasksUpsert,
  insertMemoryJob,
  insertNotification,
  insertOutboxReceipt,
  insertPruneRun,
  insertRememberClaim,
  insertRememberTurnUpsert,
  insertScheduledOccurrence,
  insertScheduledTask,
  insertUsage,
  listBackgroundRetained,
  listActionableContacts,
  listArtifactCleanupRows,
  listContactRequests,
  listDeferredCalls,
  listDuePendingOutbox,
  listDueScheduledTasks,
  listLatestOccurrencesByTask,
  listMcpDeferredCandidates,
  listNotifications,
  listPendingContactReceipts,
  listPendingContacts,
  listPendingApprovalPage,
  alignApprovalInbox,
  listPendingDeferredCalls,
  listPendingInboxEvents,
  listPendingOccurrences,
  listPiEntriesBetween,
  listPiEntriesRange,
  listReadyArtifacts,
  listRecentArtifacts,
  listRecentOutboxSummaries,
  listRecentDecisions,
  listReservedInboxRows,
  listContinuationSources,
  listScheduledTasks,
  listSettledMemoryJobsBefore,
  listUsageSince,
  updateAcceptContact,
  updateAcceptOccurrence,
  updateAcknowledgeContactReceipt,
  updateAcknowledgeUsage,
  updateAdvanceScheduledTaskCursor,
  updateCancelScheduledTask,
  updateConsumeDeferredCall,
  updateContactReceiptSubmission,
  updateDecideDeferredCall,
  updateDeclineMemoryJobsOfAgent,
  updateDeferContact,
  updateDeferInboxBatch,
  updateDeferOccurrence,
  updateDeletingArtifact,
  updateDispatchCoalescedOutbox,
  updateDispatchSingleOutbox,
  updateExpireContactReceipts,
  updateExpireContactRequests,
  updateExpireDeferredCalls,
  updateExpireDeferredCallsByIds,
  updateFailInboxEvent,
  updateFinishContactAck,
  updateFinishScheduledTask,
  updateFinishUsage,
  updateFlushPendingOutbox,
  updateInterruptUsage,
  updateMarkAllNotificationsRead,
  updateMarkInboxAdmitted,
  updateMarkMemoryChecked,
  updateMarkNotificationRead,
  updateMarkOccurrenceAdmissionStarted,
  updatePruneRun,
  updateReadyArtifact,
  updateTrashedArtifact,
  restoreArtifact,
  updateRekeyScheduledOccurrence,
  updateReopenMemoryJob,
  updateReserveInboxBatch,
  updateRetryContact,
  updateReseedScheduledTask,
  updateRetryInboxEvent,
  updateRetryMemoryJob,
  updateRetryOccurrence,
  updateScheduledTask,
  updateSettleContact,
  updateSettleContactReceipt,
  updateSettleInboxEvents,
  updateSettleMemoryJob,
  updateSettleOccurrence,
  updateStartMemoryJob,
  updateSuppressOutboxBySeqs,
  updateUsageCredential,
  insertWorkspaceFile,
  getWorkspaceFile,
  getWorkspaceFileByRequest,
  listWorkspaceFiles,
  listWorkspaceFilesByWork,
  updateWorkspaceFileState,
  claimWorkspaceFileState,
  deleteWorkspaceFile,
  purgeWorkspaceFile,
  markWorkspaceFileReady,
  listWorkspaceFileCleanup,
  getWorkspaceFileCleanupBounds,
  insertWorkSchedule,
  getWorkSchedule,
  getWorkScheduleByRequest,
  listWorkSchedules,
  listDueWorkSchedules,
  updateWorkSchedule,
  getWorkScheduleOccurrenceByDue,
  getWorkScheduleOccurrence,
  insertWorkScheduleOccurrence,
  updateWorkScheduleOccurrence,
  insertWorkScheduleCommand,
  getWorkScheduleCommand,
} as const
