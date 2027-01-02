import { describe, expect, test } from 'vite-plus/test'
import { resolveAgentRoute } from './agent-route.ts'

describe('agent route recovery', () => {
  test('treats a deleted explicit URL as missing independently of main identity', () => {
    expect(
      resolveAgentRoute({
        registryLoaded: true,
        routeAgentId: 'deleted',
        routeAgentFound: false,
        mainAgentId: 'main',
      }),
    ).toEqual({ notFound: true, mainMissing: false, recovery: 'main' })
    expect(
      resolveAgentRoute({
        registryLoaded: true,
        routeAgentId: 'deleted',
        routeAgentFound: false,
      }),
    ).toEqual({ notFound: true, mainMissing: true, recovery: 'settings' })
  })

  test('keeps valid explicit DM routes usable with or without a main agent', () => {
    expect(
      resolveAgentRoute({
        registryLoaded: true,
        routeAgentId: 'helper',
        routeAgentFound: true,
        mainAgentId: 'main',
      }),
    ).toEqual({ notFound: false, mainMissing: false, recovery: undefined })
    expect(
      resolveAgentRoute({
        registryLoaded: true,
        routeAgentId: 'helper',
        routeAgentFound: true,
      }),
    ).toEqual({ notFound: false, mainMissing: true, recovery: undefined })
  })

  test('does not report a missing explicit route before the registry loads or without a route', () => {
    expect(
      resolveAgentRoute({
        registryLoaded: false,
        routeAgentId: 'deleted',
        routeAgentFound: false,
      }).notFound,
    ).toBe(false)
    expect(
      resolveAgentRoute({
        registryLoaded: true,
        routeAgentFound: false,
        mainAgentId: 'main',
      }).notFound,
    ).toBe(false)
  })
})
