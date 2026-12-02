/**
 * Composing a message: the input at the bottom of a conversation, and the messages the agent
 * holds until its current run ends.
 *
 * @module
 */

/** The pill-shaped input: Enter sends or steers, and while the agent runs, Tab queues. */
export { default as Composer } from './ui/Composer.svelte'
/** A message the agent admitted with `followUp` and has not started yet. */
export type { QueuedMessage } from './model/queue.js'
