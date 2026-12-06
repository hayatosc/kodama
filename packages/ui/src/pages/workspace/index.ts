/**
 * The workspace page: the whole screen, from three panes on a wide screen to one pane on a phone.
 *
 * @module
 */

/** The agent list, the conversation, and the agent's details, arranged by the screen's width. */
export { default as Workspace } from './ui/Workspace.svelte'
/** The workspace connected to `AgentService`: registry rows, one event stream, and the commands. */
export { default as WorkspacePage } from './ui/WorkspacePage.svelte'
