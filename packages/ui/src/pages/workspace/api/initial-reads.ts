import { isReadable, mainAgentOf } from '#entities/agent/index.js'
import {
  createStreamedQuery,
  createStreamedValue,
  STREAM_DEADLINE_MS,
  type Streamed,
  type StreamedQuery,
} from '#shared/api/streamed-query.svelte.js'
import {
  agentApprovals,
  agentDetails,
  agentOperations,
  catalog,
  memoryReports,
  missingSeedProviders,
  openingTranscript,
  unreadCounts,
  workspace,
} from './workspace.remote.js'
import type { RemoteQuery } from '$app/server'

const CONTENT_BUDGET_MS = 500
const REGISTRY_BUDGET_MS = 200

type Value<Read extends (...args: never[]) => unknown> = Awaited<ReturnType<Read>>

type AgentReads = {
  details?: Streamed<Value<typeof agentDetails>>
  approvals?: Streamed<Value<typeof agentApprovals>>
  operations?: Streamed<Value<typeof agentOperations>>
  transcript?: Streamed<Value<typeof openingTranscript>>
}

export type InitialReads = AgentReads & {
  agentId?: string | undefined
  registry?: Streamed<Value<typeof workspace>>
  unread?: Streamed<Value<typeof unreadCounts>>
  catalog?: Streamed<Value<typeof catalog>>
  missingProviders?: Streamed<Value<typeof missingSeedProviders>>
  reports?: Streamed<Value<typeof memoryReports>>
}

const after = (ms: number): Promise<undefined> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

export async function readInitial(routeAgentId: string | undefined): Promise<InitialReads> {
  const agents = workspace().then((registry) => registry.agents)
  const registryRead = agents.then(
    () => true,
    () => true,
  )
  const responsive = Promise.race([registryRead, after(REGISTRY_BUDGET_MS)])
  const contentBudget = after(CONTENT_BUDGET_MS)
  const budget = responsive.then((read) => (read ? contentBudget : undefined))
  const deadline = after(STREAM_DEADLINE_MS)

  async function read<T>(
    query: PromiseLike<T | undefined>,
    patience: Promise<unknown>,
  ): Promise<Streamed<T>> {
    const value = Promise.race([
      query.then(
        (result) => result,
        () => undefined,
      ),
      deadline,
    ])
    let first: Streamed<T> = { arriving: value }
    const settled = value.then((result) => {
      first = result === undefined ? undefined : { value: result }
    })
    await Promise.race([settled, patience])
    return first
  }

  const opened =
    routeAgentId === undefined ? agents.then(mainAgentOf) : Promise.resolve(routeAgentId)
  const readOpened = <T>(
    query: (agentId: string) => PromiseLike<T>,
    patience: Promise<unknown>,
  ): Promise<Streamed<T>> =>
    read(
      opened.then((agentId) => (agentId === undefined ? undefined : query(agentId))),
      patience,
    )

  const content = Promise.all([
    read(workspace(), budget),
    readOpened(openingTranscript, budget),
    readOpened((agentId) => agentApprovals({ agentId }), budget),
    read(
      agents.then((rows) => (mainAgentOf(rows) ? undefined : missingSeedProviders())),
      budget,
    ),
    read(
      agents.then((rows) => {
        const agent = rows.find((candidate) => candidate.agentId === routeAgentId)
        return agent?.kind === 'dedicated' && isReadable(agent.status) ? memoryReports() : undefined
      }),
      budget,
    ),
  ])
  const [
    [registry, transcript, approvals, missingProviders, reports],
    unread,
    tools,
    details,
    operations,
  ] = await Promise.all([
    content,
    read(unreadCounts(), content),
    read(catalog(), content),
    readOpened(agentDetails, content),
    readOpened(agentOperations, content),
  ])
  return {
    agentId:
      routeAgentId ??
      (registry && 'value' in registry ? mainAgentOf(registry.value.agents) : undefined),
    registry,
    unread,
    catalog: tools,
    details,
    approvals,
    operations,
    transcript,
    missingProviders,
    reports,
  }
}

export function createWorkspaceReads(initial: InitialReads) {
  let openedAgentId = initial.agentId
  if (initial.registry && 'arriving' in initial.registry)
    void initial.registry.arriving.then(
      (registry) => {
        openedAgentId ??= registry && mainAgentOf(registry.agents)
      },
      () => undefined,
    )

  function forAgent<T>(
    query: (agentId: string) => RemoteQuery<T>,
    first: Streamed<T>,
  ): (agentId: string) => StreamedQuery<T> {
    if (!first) return query
    const opened = createStreamedQuery(() => {
      if (openedAgentId === undefined) throw new Error('No agent was opened')
      return query(openedAgentId)
    }, first)
    return (agentId) => (agentId === openedAgentId ? opened : query(agentId))
  }

  return {
    get openedAgentId() {
      return openedAgentId
    },
    registry: createStreamedQuery(workspace, initial.registry),
    unread: createStreamedQuery(unreadCounts, initial.unread),
    catalog: createStreamedQuery(catalog, initial.catalog),
    missingProviders: createStreamedQuery(missingSeedProviders, initial.missingProviders),
    reports: createStreamedQuery(memoryReports, initial.reports),
    details: forAgent(agentDetails, initial.details),
    approvals: forAgent((agentId) => agentApprovals({ agentId }), initial.approvals),
    operations: forAgent(agentOperations, initial.operations),
    transcript: createStreamedValue(initial.transcript),
  }
}

export function warmAgent(agentId: string, routeAgentId: string | undefined): void {
  const agents = workspace().current?.agents ?? []
  const shownAgentId = routeAgentId ?? mainAgentOf(agents)
  const agent = agents.find((candidate) => candidate.agentId === agentId)
  if (!agent || agentId === shownAgentId) return
  void Promise.allSettled([
    agentDetails(agentId),
    ...(agent.kind === 'working' && isReadable(agent.status)
      ? [agentApprovals({ agentId }), agentOperations(agentId)]
      : []),
  ])
}
