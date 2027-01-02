import { command, query } from '$app/server'
import * as v from 'valibot'
import { agentService } from '#shared/server/agent-service.server.js'
import { AgentId, attempt } from './settings-remote-common.js'
import type { UsageQuery } from '@kodama/agents/protocol'

const UsageRange = v.object({
  from: v.pipe(v.string(), v.isoDate()),
  to: v.pipe(v.string(), v.isoDate()),
  groupBy: v.picklist(['day', 'agent', 'credential', 'model']),
  agentId: v.optional(AgentId),
})

function readUsage(request: UsageQuery) {
  return attempt(() => agentService().usage({ ...request, limit: 200 }))
}

export const usage = query(UsageRange, readUsage)

export const readUsagePage = command(
  v.object({ ...UsageRange.entries, cursor: v.pipe(v.string(), v.maxLength(1_000)) }),
  readUsage,
)

const AuditSearch = v.pipe(v.string(), v.trim(), v.maxLength(200))

export const audit = query(
  v.object({
    targetId: v.optional(v.pipe(v.string(), v.maxLength(128))),
    action: v.optional(v.pipe(v.string(), v.maxLength(200))),
    source: v.optional(v.picklist(['operator', 'system'])),
    from: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
    to: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
    search: v.optional(AuditSearch),
    before: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  }),
  async (request) =>
    attempt(() =>
      agentService().audit({
        limit: 50,
        ...(request.targetId ? { targetId: request.targetId } : {}),
        ...(request.action ? { action: request.action } : {}),
        ...(request.source ? { source: request.source } : {}),
        ...(request.from === undefined ? {} : { from: request.from }),
        ...(request.to === undefined ? {} : { to: request.to }),
        ...(request.search ? { search: request.search } : {}),
        ...(request.before ? { before: request.before } : {}),
      }),
    ),
)

export const consistency = query(() =>
  attempt(async () => (await agentService().consistencyReport()) ?? null),
)

export const runConsistency = command(() => attempt(() => agentService().checkConsistency()))
