import { command, getRequestEvent, query } from '$app/server'
import { isReadable } from '#entities/agent/index.js'
import { service } from './remote-common.js'

export const workspace = query(async () => {
  const rpc = service()
  const [agents, workspaces] = await Promise.all([rpc.listAgents(), rpc.listWorkspaces()])
  return { agents, workspaces, operator: getRequestEvent().locals.operator }
})

export const unreadCounts = query(async (): Promise<Record<string, number | null>> => {
  const { agents } = await workspace()
  const rpc = service()
  return Object.fromEntries(
    await Promise.all(
      agents
        .filter((agent) => agent.kind === 'working' && isReadable(agent.status))
        .map(async (agent) => {
          try {
            return [agent.agentId, await rpc.unreadNotificationCount(agent.agentId)] as const
          } catch {
            return [agent.agentId, null] as const
          }
        }),
    ),
  )
})

export const missingSeedProviders = query(async () => {
  const rpc = service()
  const [needed, registered, models] = await Promise.all([
    rpc.seedProviders(),
    rpc.listCredentials(),
    rpc.catalog(),
  ])
  const active = new Set(
    registered
      .filter((credential) => credential.status === 'active')
      .map((credential) => credential.provider),
  )
  const missing = needed.filter((provider) => !active.has(provider))
  // A connected provider can stand in for the preferred default. With none, the
  // empty state asks for any provider instead of naming OpenAI.
  if (missing.length === 0 || models.models.length > 0) return []
  return ['any']
})

export const createFirstAgent = command(async () => {
  await service().seed()
  void workspace().refresh()
})

export const catalog = query(async () => service().catalog())
