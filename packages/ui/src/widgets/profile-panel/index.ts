/**
 * The profile panel: an agent's profile in the right pane.
 *
 * @see design/components/ProfilePanel
 * @module
 */

/** Who the agent is, what runs it, what it remembers, and which tools it may use. */
export { default as ProfilePanel } from './ui/ProfilePanel.svelte'
/** The panel's data, the words for memory kinds, origins, and tool policies, and how it writes them. */
export {
  MEMORY_KIND_WORDS,
  MEMORY_ORIGIN_WORDS,
  TOOL_POLICY_WORDS,
  currentTasks,
  filterMemories,
  formatMemoryDate,
  formatNextRun,
  formatRule,
  nextRun,
  taskLabel,
  type AgentTool,
  type ProfileAgent,
  type ToolPolicy,
} from './model/profile.js'
