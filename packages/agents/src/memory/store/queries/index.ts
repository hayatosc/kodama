import findActiveDuplicateMemoryRecord from './find_active_duplicate_memory_record.sql'
import deleteMemoryTermsByRecord from './delete_memory_terms_by_record.sql'
import getWorkspaceMemoryRequest from './get_workspace_memory_request.sql'
import listWorkspaceRoomRecords from './list_workspace_room_records.sql'
import insertWorkspaceMemoryRequest from './insert_workspace_memory_request.sql'
import deleteOldMemoryLedger from './delete_old_memory_ledger.sql'
import deleteOldRevisionClaims from './delete_old_revision_claims.sql'
import deletePurgeArchiveSegments from './delete_purge_archive_segments.sql'
import deletePurgeExtractionCheckpoint from './delete_purge_extraction_checkpoint.sql'
import deletePurgeMemoryLedger from './delete_purge_memory_ledger.sql'
import deletePurgeMemoryRecords from './delete_purge_memory_records.sql'
import deletePurgeMemoryTerms from './delete_purge_memory_terms.sql'
import deletePurgeRevisionClaims from './delete_purge_revision_claims.sql'
import deletePurgeScopeRevision from './delete_purge_scope_revision.sql'
import deletePurgeSkills from './delete_purge_skills.sql'
import deletePurgeTaskProgress from './delete_purge_task_progress.sql'
import getActiveRecordRevision from './get_active_record_revision.sql'
import getArchiveSegmentById from './get_archive_segment_by_id.sql'
import getExtractionCheckpoint from './get_extraction_checkpoint.sql'
import getWorkspaceExtractionCheckpoint from './get_workspace_extraction_checkpoint.sql'
import getExtractionCheckpointRow from './get_extraction_checkpoint_row.sql'
import getWorkspaceExtractionCheckpointRow from './get_workspace_extraction_checkpoint_row.sql'
import getJobOutcome from './get_job_outcome.sql'
import getMemoryLedger from './get_memory_ledger.sql'
import getMemoryOp from './get_memory_op.sql'
import getMemoryRecordById from './get_memory_record_by_id.sql'
import getNextArchiveSegment from './get_next_archive_segment.sql'
import getSkill from './get_skill.sql'
import getTaskProgress from './get_task_progress.sql'
import insertArchiveSegment from './insert_archive_segment.sql'
import insertConsolidationCutoff from './insert_consolidation_cutoff.sql'
import insertExtractionCheckpoint from './insert_extraction_checkpoint.sql'
import insertWorkspaceExtractionCheckpoint from './insert_workspace_extraction_checkpoint.sql'
import insertJobFailure from './insert_job_failure.sql'
import insertMemoryConflict from './insert_memory_conflict.sql'
import insertMemoryLedger from './insert_memory_ledger.sql'
import insertMemoryOp from './insert_memory_op.sql'
import insertMemoryRecord from './insert_memory_record.sql'
import insertMemoryTerms from './insert_memory_terms.sql'
import insertRevisionClaim from './insert_revision_claim.sql'
import insertScopeRevisionUpsert from './insert_scope_revision_upsert.sql'
import insertSharedSourceFence from './insert_shared_source_fence.sql'
import insertSkill from './insert_skill.sql'
import insertSkillCurationFence from './insert_skill_curation_fence.sql'
import insertTaskProgress from './insert_task_progress.sql'
import insertUsedPromptScopeRevisions from './insert_used_prompt_scope_revisions.sql'
import listActiveRecordContents from './list_active_record_contents.sql'
import listActiveRecordsById from './list_active_records_by_id.sql'
import listAgentMemories from './list_agent_memories.sql'
import listChangedScopes from './list_changed_scopes.sql'
import listCompletedTasksBefore from './list_completed_tasks_before.sql'
import listConsolidationRecords from './list_consolidation_records.sql'
import listCountActiveRecordsByScope from './list_count_active_records_by_scope.sql'
import listHistorySegments from './list_history_segments.sql'
import listMemories from './list_memories.sql'
import listWorkspaceMemoryRecords from './list_workspace_memory_records.sql'
import listMemoryRecordScopesByRun from './list_memory_record_scopes_by_run.sql'
import listMemoryAgentIds from './list_memory_agent_ids.sql'
import listMemoryReports from './list_memory_reports.sql'
import listOverridesOfRequired from './list_overrides_of_required.sql'
import listPageCorrections from './list_page_corrections.sql'
import listPageMemories from './list_page_memories.sql'
import listPromptRecords from './list_prompt_records.sql'
import listRecordsWithTermExact from './list_records_with_term_exact.sql'
import listRecordsWithTermPrefix from './list_records_with_term_prefix.sql'
import listResegmentRecords from './list_resegment_records.sql'
import listScopeRevisions from './list_scope_revisions.sql'
import listSkills from './list_skills.sql'
import listStaleSkills from './list_stale_skills.sql'
import listTaskProgress from './list_task_progress.sql'
import listVisibleSkills from './list_visible_skills.sql'
import listVisibleTasks from './list_visible_tasks.sql'
import updateArchiveTaskProgress from './update_archive_task_progress.sql'
import updateExtractionCheckpoint from './update_extraction_checkpoint.sql'
import updateWorkspaceExtractionCheckpoint from './update_workspace_extraction_checkpoint.sql'
import updateIncrementMemoryRecordUse from './update_increment_memory_record_use.sql'
import updateIncrementSkillUse from './update_increment_skill_use.sql'
import updateMemoryRecordContent from './update_memory_record_content.sql'
import updateMemoryRecordImportance from './update_memory_record_importance.sql'
import updateMemoryRecordOperator from './update_memory_record_operator.sql'
import updateMemoryOverrideTarget from './update_memory_override_target.sql'
import updateMemoryRecordInvalid from './update_memory_record_invalid.sql'
import updateMemoryRecordSuperseded from './update_memory_record_superseded.sql'
import updateRecordSearchVersion from './update_record_search_version.sql'
import updateSkill from './update_skill.sql'
import updateSkillSelectionRevision from './update_skill_selection_revision.sql'
import updateSkillStatus from './update_skill_status.sql'
import updateTaskProgress from './update_task_progress.sql'

export const queries = {
  deleteMemoryTermsByRecord,
  findActiveDuplicateMemoryRecord,
  getWorkspaceMemoryRequest,
  listWorkspaceRoomRecords,
  insertWorkspaceMemoryRequest,
  deleteOldMemoryLedger,
  deleteOldRevisionClaims,
  deletePurgeArchiveSegments,
  deletePurgeExtractionCheckpoint,
  deletePurgeMemoryLedger,
  deletePurgeMemoryRecords,
  deletePurgeMemoryTerms,
  deletePurgeRevisionClaims,
  deletePurgeScopeRevision,
  deletePurgeSkills,
  deletePurgeTaskProgress,
  getActiveRecordRevision,
  getArchiveSegmentById,
  getExtractionCheckpoint,
  getWorkspaceExtractionCheckpoint,
  getExtractionCheckpointRow,
  getWorkspaceExtractionCheckpointRow,
  getJobOutcome,
  getMemoryLedger,
  getMemoryOp,
  getMemoryRecordById,
  getNextArchiveSegment,
  getSkill,
  getTaskProgress,
  insertArchiveSegment,
  insertConsolidationCutoff,
  insertExtractionCheckpoint,
  insertWorkspaceExtractionCheckpoint,
  insertJobFailure,
  insertMemoryConflict,
  insertMemoryLedger,
  insertMemoryOp,
  insertMemoryRecord,
  insertMemoryTerms,
  insertRevisionClaim,
  insertScopeRevisionUpsert,
  insertSharedSourceFence,
  insertSkill,
  insertSkillCurationFence,
  insertTaskProgress,
  insertUsedPromptScopeRevisions,
  listActiveRecordContents,
  listActiveRecordsById,
  listAgentMemories,
  listChangedScopes,
  listCompletedTasksBefore,
  listConsolidationRecords,
  listCountActiveRecordsByScope,
  listHistorySegments,
  listMemories,
  listWorkspaceMemoryRecords,
  listMemoryRecordScopesByRun,
  listMemoryAgentIds,
  listMemoryReports,
  listOverridesOfRequired,
  listPageCorrections,
  listPageMemories,
  listPromptRecords,
  listRecordsWithTermExact,
  listRecordsWithTermPrefix,
  listResegmentRecords,
  listScopeRevisions,
  listSkills,
  listStaleSkills,
  listTaskProgress,
  listVisibleSkills,
  listVisibleTasks,
  updateArchiveTaskProgress,
  updateExtractionCheckpoint,
  updateWorkspaceExtractionCheckpoint,
  updateIncrementMemoryRecordUse,
  updateIncrementSkillUse,
  updateMemoryRecordContent,
  updateMemoryRecordImportance,
  updateMemoryRecordOperator,
  updateMemoryOverrideTarget,
  updateMemoryRecordInvalid,
  updateMemoryRecordSuperseded,
  updateRecordSearchVersion,
  updateSkill,
  updateSkillSelectionRevision,
  updateSkillStatus,
  updateTaskProgress,
} as const
