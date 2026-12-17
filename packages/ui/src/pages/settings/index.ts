/**
 * The settings dialog: agents and their lifecycle, configuration versions, credentials, usage,
 * audit, and the consistency report, opened over the workspace from the URL fragment.
 *
 * @module
 */

/** The settings in a modal over the page, open while the fragment is `#settings…`. */
export { default as SettingsDialog } from './ui/SettingsDialog.svelte'
/** Standalone MCP OAuth and Bearer connection flow (`/auth/mcp/connect`). */
export { default as McpConnectPage } from './ui/McpConnectPage.svelte'
/** Fixed OAuth callback result screen (`/auth/mcp/result`). */
export { default as McpResultPage } from './ui/McpResultPage.svelte'
