export function resolveAgentRoute(input: {
  registryLoaded: boolean
  routeAgentId?: string
  routeAgentFound: boolean
  mainAgentId?: string
}) {
  const notFound =
    input.registryLoaded && input.routeAgentId !== undefined && !input.routeAgentFound
  const mainMissing = input.mainAgentId === undefined
  return {
    notFound,
    mainMissing,
    recovery: notFound ? (mainMissing ? ('settings' as const) : ('main' as const)) : undefined,
  }
}
