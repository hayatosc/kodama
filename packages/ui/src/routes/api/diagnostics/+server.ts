/** Read-only operator diagnostics. Access authentication runs in hooks.server.ts. @module */
import { json } from '@sveltejs/kit'
import * as v from 'valibot'
import { isReadable } from '#entities/agent/index.js'
import { agentService } from '#shared/server/agent-service.server.js'
import type { RequestHandler } from './$types'

const headers = { 'cache-control': 'private, no-store' }

const SubmissionId = v.pipe(v.string(), v.regex(/^[1-9]\d*$/u), v.toNumber(), v.safeInteger())

/** Discover readable agent IDs or inspect a single agent by ID or slug. */
export const GET: RequestHandler = async ({ url }) => {
  const ref = url.searchParams.get('agent')
  const id = url.searchParams.get('submission')
  const submission = id === null ? undefined : v.safeParse(SubmissionId, id)
  if (submission && (!ref || !submission.success)) {
    return json({ error: 'invalid_submission' }, { status: 400, headers })
  }
  const service = agentService()
  const agents = (await service.listAgents({ kind: 'working' })).filter((agent) =>
    isReadable(agent.status),
  )
  if (ref === null)
    return json(
      agents.map(({ agentId, slug }) => ({ agentId, slug })),
      { headers },
    )
  const agent = agents.find((row) => row.agentId === ref || row.slug === ref)
  if (!agent) return json({ error: 'agent_not_found' }, { status: 404, headers })
  const report = await service.diagnostics(
    agent.agentId,
    submission?.success ? submission.output : undefined,
  )
  return json(report, { headers })
}
