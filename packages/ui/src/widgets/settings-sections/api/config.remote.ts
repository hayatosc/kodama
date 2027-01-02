import { command, query } from '$app/server'
import * as v from 'valibot'
import { agentService } from '#shared/server/agent-service.server.js'
import { HISTORY_PAGE } from '../model/admin.js'
import { ConfigComment, SettingsJson } from '../model/inputs.js'
import { AgentId, attempt, RequestId, Version } from './settings-remote-common.js'

export const configHistoryPage = query(
  v.object({ agentId: AgentId, before: v.pipe(v.number(), v.integer(), v.minValue(2)) }),
  ({ agentId, before }) =>
    attempt(() => agentService().configHistory(agentId, { before, limit: HISTORY_PAGE })),
)

export const writeConfig = command(
  v.object({
    requestId: RequestId,
    agentId: AgentId,
    expectedVersion: Version,
    settingsJson: SettingsJson,
    comment: v.optional(ConfigComment),
  }),
  ({ requestId, agentId, expectedVersion, settingsJson: settings, comment }) =>
    attempt(() =>
      agentService().updateConfig(agentId, {
        requestId,
        expectedVersion,
        settings,
        ...(comment ? { comment } : {}),
      }),
    ),
)

export const rollbackConfig = command(
  v.object({
    requestId: RequestId,
    agentId: AgentId,
    toVersion: Version,
    expectedVersion: Version,
  }),
  async ({ requestId, agentId, toVersion, expectedVersion }) => {
    return attempt(() =>
      agentService().rollbackConfig(agentId, {
        requestId,
        toVersion,
        expectedVersion,
      }),
    )
  },
)
