import { isReadable, mainAgentOf } from '#entities/agent/index.js'
import {
  agentApprovals,
  agentDetails,
  agentOperations,
  catalog,
  memoryReports,
  missingSeedProviders,
  openingTranscript,
  workspace,
} from './workspace.remote.js'
import type { AgentSummary } from '@kodama/agents/protocol'

const READ_DEADLINE_MS = 3_000

type Value<Read extends (...args: never[]) => unknown> = Awaited<ReturnType<Read>>

export type Registry = Value<typeof workspace>

export type InitialReads = {
  missingProviders?: Value<typeof missingSeedProviders> | undefined
  catalog?: Value<typeof catalog> | undefined
  details?: Value<typeof agentDetails> | undefined
  approvals?: Value<typeof agentApprovals> | undefined
  operations?: Value<typeof agentOperations> | undefined
  reports?: Value<typeof memoryReports> | undefined
  transcript?: Value<typeof openingTranscript> | undefined
}

function untilDeadline(): <T>(read: PromiseLike<T>) => Promise<T | undefined> {
  const deadline = new Promise<undefined>((resolve) => {
    setTimeout(resolve, READ_DEADLINE_MS)
  })
  return (read) =>
    Promise.race([
      read.then(
        (value) => value,
        () => undefined,
      ),
      deadline,
    ])
}

function isConversation(agent: AgentSummary): boolean {
  return agent.kind === 'working' && isReadable(agent.status)
}

export function readRegistry(): Promise<Registry | undefined> {
  return untilDeadline()(workspace())
}

export async function readInitial(
  registry: Registry | undefined,
  agentId = registry && mainAgentOf(registry.agents),
): Promise<InitialReads> {
  if (!registry) return {}
  const read = untilDeadline()
  if (!mainAgentOf(registry.agents)) return { missingProviders: await read(missingSeedProviders()) }
  const agent = registry.agents.find((candidate) => candidate.agentId === agentId)
  if (!agent) return {}
  const id = agent.agentId
  const conversation = isConversation(agent)
  const [tools, details, approvals, operations, transcript, reports] = await Promise.all([
    read(catalog()),
    read(agentDetails(id)),
    conversation ? read(agentApprovals({ agentId: id })) : undefined,
    conversation ? read(agentOperations(id)) : undefined,
    conversation ? read(openingTranscript(id)) : undefined,
    agent.kind === 'dedicated' && isReadable(agent.status) ? read(memoryReports()) : undefined,
  ])
  return { catalog: tools, details, approvals, operations, transcript, reports }
}

export function warmAgent(agentId: string): void {
  const agent = workspace().current?.agents.find((candidate) => candidate.agentId === agentId)
  if (!agent) return
  void Promise.allSettled([
    agentDetails(agentId),
    ...(isConversation(agent) ? [agentApprovals({ agentId }), agentOperations(agentId)] : []),
  ])
}
