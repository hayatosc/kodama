/**
 * The admin pages: agents and their lifecycle, configuration versions, credentials, usage,
 * audit, and the consistency report.
 *
 * @module
 */

/** Every agent, credential, usage, audit, and the consistency report, in tabs. */
export { default as AdminPage } from './ui/AdminPage.svelte'
/** One agent: its name, state, configuration editor, and versions. */
export { default as AgentAdminPage } from './ui/AgentAdminPage.svelte'
