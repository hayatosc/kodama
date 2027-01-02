import { fn } from 'storybook/test'
import { consistencyReport, scenario, usagePage } from '../settings.js'
import { answer, read, readNow } from './common.js'
import type { AuditQuery, UsageQuery } from '@kodama/agents/protocol'

export const usage = fn((_request: UsageQuery) =>
  read('usage', () => usagePage(scenario.usageIncomplete)),
)

export const readUsagePage = fn((_request: UsageQuery & { cursor: string }) =>
  readNow('usage', () => usagePage(scenario.usageIncomplete)),
)

export const audit = fn((request: AuditQuery) =>
  read('audit', () => {
    if (Object.keys(request).length === 0) return scenario.audit
    const needle = request.search?.trim().toLocaleLowerCase()
    const entries = scenario.audit.entries.filter(
      (entry) =>
        (!request.targetId || entry.targetId === request.targetId) &&
        (!request.action || entry.action === request.action) &&
        (!request.source || entry.source === request.source) &&
        (request.from === undefined || entry.at >= request.from) &&
        (request.to === undefined || entry.at < request.to) &&
        (!needle ||
          [entry.action, entry.opId, entry.targetId, JSON.stringify(entry.detail)]
            .join(' ')
            .toLocaleLowerCase()
            .includes(needle)) &&
        (request.before === undefined || entry.seq < request.before),
    )
    return { entries, nextCursor: null }
  }),
)

export const consistency = fn(() => read('consistency', () => scenario.consistency))

export const runConsistency = fn(() => answer(consistencyReport))
