/**
 * Resolving a tool call the agent deferred for approval.
 *
 * @see docs/agents.md — Tool approvals
 * @module
 */

/** A deferred call in the conversation, with 承認 and 拒否 while it is pending. */
export { default as ApprovalRequest } from './ui/ApprovalRequest.svelte'
/** The words for each state, and how the request prints its arguments and deadline. */
export { APPROVAL_STATE_WORDS, formatArguments, formatDeadline } from './model/approval.js'
