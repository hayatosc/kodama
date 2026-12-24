import { isReadable, mainAgentOf } from '#entities/agent/index.js'
import {
  createStreamedQuery,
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

const RENDER_BUDGET_MS = 500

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
  const budget = after(RENDER_BUDGET_MS)
  const deadline = after(STREAM_DEADLINE_MS)

  async function read<T>(
    query: PromiseLike<T>,
    patience: Promise<unknown> = budget,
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

  async function readAgent(agentId: string): Promise<AgentReads> {
    const [details, approvals, operations, transcript] = await Promise.all([
      read(agentDetails(agentId)),
      read(agentApprovals({ agentId })),
      read(agentOperations(agentId)),
      read(openingTranscript(agentId)),
    ])
    return { details, approvals, operations, transcript }
  }

  async function readOpened(): Promise<InitialReads> {
    const routed = routeAgentId === undefined ? undefined : readAgent(routeAgentId)
    const registry = await read(workspace())
    const agents = registry && 'value' in registry ? registry.value.agents : undefined
    const mainAgentId = agents && mainAgentOf(agents)
    const agentId = routeAgentId ?? mainAgentId
    const agent = agents?.find((candidate) => candidate.agentId === agentId)
    const [opened, missingProviders, reports] = await Promise.all([
      routed ?? (agentId === undefined ? {} : readAgent(agentId)),
      agents && !mainAgentId ? read(missingSeedProviders()) : undefined,
      agent?.kind === 'dedicated' && isReadable(agent.status) ? read(memoryReports()) : undefined,
    ])
    return { ...opened, agentId, registry, missingProviders, reports }
  }

  const shown = Promise.all([readOpened(), read(catalog())])
  const [[opened, tools], unread] = await Promise.all([shown, read(unreadCounts(), shown)])
  return { ...opened, catalog: tools, unread }
}

export function createWorkspaceReads(initial: InitialReads) {
  function forAgent<T>(
    query: (agentId: string) => RemoteQuery<T>,
    first: Streamed<T>,
  ): (agentId: string) => StreamedQuery<T> {
    const { agentId: openedId } = initial
    if (openedId === undefined) return query
    const opened = createStreamedQuery(query(openedId), first)
    return (agentId) => (agentId === openedId ? opened : query(agentId))
  }

  return {
    registry: createStreamedQuery(workspace(), initial.registry),
    unread: createStreamedQuery(unreadCounts(), initial.unread),
    catalog: createStreamedQuery(catalog(), initial.catalog),
    missingProviders: createStreamedQuery(missingSeedProviders(), initial.missingProviders),
    reports: createStreamedQuery(memoryReports(), initial.reports),
    details: forAgent(agentDetails, initial.details),
    approvals: forAgent((agentId) => agentApprovals({ agentId }), initial.approvals),
    operations: forAgent(agentOperations, initial.operations),
    transcript: forAgent(openingTranscript, initial.transcript),
  }
}

export function warmAgent(agentId: string): void {
  const agent = workspace().current?.agents.find((candidate) => candidate.agentId === agentId)
  if (!agent) return
  void Promise.allSettled([
    agentDetails(agentId),
    ...(agent.kind === 'working' && isReadable(agent.status)
      ? [agentApprovals({ agentId }), agentOperations(agentId)]
      : []),
  ])
}
