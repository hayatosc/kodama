import type { AgentSummary, CredentialMetadata } from '@kodama/agents/protocol'

export type NameOf = (id: string) => string | undefined

export function providerName(providerId: string, providers?: ReadonlyMap<string, string>): string {
  return providers?.get(providerId) ?? providerId
}

export function namesOf(
  agents: readonly Pick<AgentSummary, 'agentId' | 'displayName'>[],
  credentials: readonly Pick<CredentialMetadata, 'credentialId' | 'provider' | 'createdAt'>[],
  servers: readonly { serverId: string; name: string }[] = [],
  providers?: ReadonlyMap<string, string>,
): NameOf {
  const numbers = credentialNumbers(credentials)
  const names = new Map<string, string>([
    ...agents.map((agent) => [agent.agentId, agent.displayName] as const),
    ...credentials.map(
      (row) =>
        [row.credentialId, credentialName(row, numbers.get(row.credentialId), providers)] as const,
    ),
    ...servers.map((server) => [server.serverId, server.name] as const),
  ])
  return (id) => names.get(id)
}

export function credentialNumbers(
  credentials: readonly Pick<CredentialMetadata, 'credentialId' | 'provider' | 'createdAt'>[],
): Map<string, number> {
  const ordered = credentials.toSorted(
    (a, b) => a.createdAt - b.createdAt || a.credentialId.localeCompare(b.credentialId),
  )
  const counts = new Map<string, number>()
  const numbers = new Map<string, number>()
  for (const row of ordered) {
    const next = (counts.get(row.provider) ?? 0) + 1
    counts.set(row.provider, next)
    numbers.set(row.credentialId, next)
  }
  return numbers
}

export function credentialName(
  row: Pick<CredentialMetadata, 'provider'>,
  number?: number,
  providers?: ReadonlyMap<string, string>,
): string {
  const label = providerName(row.provider, providers)
  return number === undefined ? label : `${label} ${number}`
}
