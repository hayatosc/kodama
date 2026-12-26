export const panels = {
  agent: () => import('./AgentDetail.svelte'),
  agents: () => import('./AgentsPanel.svelte'),
  audit: () => import('./AuditPanel.svelte'),
  consistency: () => import('./ConsistencyPanel.svelte'),
  credentials: () => import('./CredentialsPanel.svelte'),
  mcp: () => import('./McpPanel.svelte'),
  server: () => import('./McpServerDetail.svelte'),
  provider: () => import('./ProviderDetail.svelte'),
  usage: () => import('./UsagePanel.svelte'),
}
