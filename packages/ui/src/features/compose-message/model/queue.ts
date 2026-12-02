/**
 * The messages waiting behind the agent's current run.
 *
 * @module
 */

/**
 * One message sent with `whenBusy: 'followUp'` that the agent has admitted but not started. The
 * agent's inbox (`inbox_update`, or a snapshot's `inbox`) lists only submission IDs, so the text
 * is the one this screen sent under that ID.
 */
export type QueuedMessage = { submissionId: number; text: string }
