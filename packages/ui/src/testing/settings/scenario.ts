import { SvelteMap } from 'svelte/reactivity'
import { ids } from '../workspace.js'
import { agentRows } from './agents.js'
import { credentialRows } from './credentials.js'
import {
  mcpClientDocument,
  mcpServerDetails,
  mcpServerRows,
  mcpServerSummaries,
  type McpServerDetailData,
} from './mcp.js'
import { auditPage, consistencyReport } from './usage.js'
import type { McpClientDocument, McpServer, McpServerSummary } from '#shared/lib/mcp.js'
import type {
  AgentSummary,
  AuditPage,
  ConsistencyReport,
  CredentialCoverage,
  CredentialMetadata,
} from '@kodama/agents/protocol'

export function coverageOf(credentialId: string): CredentialCoverage {
  const found = scenario.credentials.find((row) => row.credentialId === credentialId)
  if (!found) throw new Error(`No mock credential ${credentialId}`)
  const agents =
    found.status === 'revoked'
      ? []
      : found.provider === 'openai'
        ? [ids.kodama, ids.research, ids.writer]
        : found.provider === 'xai'
          ? [ids.clipper]
          : []
  return { credential: found, agents }
}
export type SettingsRead =
  | 'adminAgents'
  | 'mainAgentState'
  | 'agentPresets'
  | 'agentConfig'
  | 'configHistoryPage'
  | 'credentials'
  | 'credentialCoverage'
  | 'mcpCatalog'
  | 'mcpServerDetail'
  | 'usage'
  | 'audit'
  | 'consistency'

export interface SettingsScenario {
  agents: AgentSummary[]
  credentials: CredentialMetadata[]
  mcpServers: McpServer[]
  mcpSummaries: Record<string, McpServerSummary>
  mcpClientMetadata: McpClientDocument | null
  mcpDetails: Record<string, McpServerDetailData>
  usageIncomplete: boolean
  audit: AuditPage
  consistency: ConsistencyReport | null
  failing: SettingsRead[]
}

const initial: SettingsScenario = {
  agents: agentRows,
  credentials: credentialRows,
  mcpServers: mcpServerRows,
  mcpSummaries: mcpServerSummaries,
  mcpClientMetadata: mcpClientDocument,
  mcpDetails: mcpServerDetails,
  usageIncomplete: false,
  audit: auditPage,
  consistency: consistencyReport,
  failing: [],
}

export const scenario: SettingsScenario = { ...initial }

export const savedAgents = new SvelteMap<string, AgentSummary>()

export function useSettings(change: Partial<SettingsScenario> = {}): void {
  savedAgents.clear()
  Object.assign(scenario, initial, change)
}

export function refusal(message: string): { status: 400; body: { message: string } } {
  return { status: 400, body: { message } }
}
