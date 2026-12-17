import { command, query } from '$app/server'
import { error } from '@sveltejs/kit'
import * as v from 'valibot'
import { isServiceRefusal } from '#shared/api/failure.js'
import { agentService } from '#shared/server/agent-service.server.js'
import { HISTORY_PAGE } from '../model/admin.js'
import {
  CallbackInput,
  ConfigComment,
  DisplayName,
  LoginOption,
  Provider,
  Secret,
  SettingsJson,
  Slug,
} from '../model/inputs.js'
import type { UsageQuery } from '@kodama/agents/protocol'

const AgentId = v.pipe(v.string(), v.uuid())
const CredentialId = v.pipe(v.string(), v.uuid())
const Version = v.pipe(v.number(), v.integer(), v.minValue(1))
const RequestId = v.pipe(v.string(), v.uuid())

function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure)
}

async function attempt<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (failure) {
    error(isServiceRefusal(failure) ? 400 : 502, messageOf(failure))
  }
}

export const adminAgents = query(() => attempt(() => agentService().listAgents()))

export const agentConfig = query(AgentId, (agentId) =>
  attempt(async () => {
    const rpc = agentService()
    const agent = await rpc.getAgent(agentId)
    const removed = agent.status === 'deleting' || agent.status === 'deleted'
    const [config, history] = removed
      ? [undefined, []]
      : await Promise.all([
          rpc.getConfig(agentId),
          rpc.configHistory(agentId, { limit: HISTORY_PAGE }),
        ])
    return { agent, config, history }
  }),
)

export const configHistoryPage = query(
  v.object({ agentId: AgentId, before: v.pipe(v.number(), v.integer(), v.minValue(2)) }),
  ({ agentId, before }) =>
    attempt(() => agentService().configHistory(agentId, { before, limit: HISTORY_PAGE })),
)

export const renameAgent = command(
  v.object({
    agentId: AgentId,
    displayName: v.optional(DisplayName),
    slug: v.optional(v.union([Slug, v.literal('')])),
  }),
  async ({ agentId, displayName, slug }) => {
    return attempt(() =>
      agentService().renameAgent(agentId, {
        ...(displayName === undefined ? {} : { displayName }),
        ...(slug === undefined ? {} : { slug: slug === '' ? null : slug }),
      }),
    )
  },
)

const LifecycleAction = v.picklist(['pause', 'resume', 'archive', 'restore', 'delete'])

export const moveAgent = command(
  v.object({ agentId: AgentId, action: LifecycleAction }),
  async ({ agentId, action }) => {
    const rpc = agentService()
    return attempt(() => {
      switch (action) {
        case 'pause':
          return rpc.pauseAgent(agentId)
        case 'resume':
          return rpc.resumeAgent(agentId)
        case 'archive':
          return rpc.archiveAgent(agentId)
        case 'restore':
          return rpc.restoreAgent(agentId)
        case 'delete':
          return rpc.deleteAgent(agentId)
      }
    })
  },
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

export const credentials = query(() => attempt(() => agentService().listCredentials()))

export const credentialCoverage = query(CredentialId, (credentialId) =>
  attempt(() => agentService().credentialCoverage(credentialId)),
)

export const readCoverage = command(CredentialId, (credentialId) =>
  attempt(() => agentService().credentialCoverage(credentialId)),
)

export const readCredentials = command(() => attempt(() => agentService().listCredentials()))

export const registerCredential = command(
  v.object({
    expectedCredentialId: v.nullable(CredentialId),
    requestId: RequestId,
    provider: Provider,
    secret: Secret,
  }),
  (request) => attempt(() => agentService().putCredential(request)),
)

/** Pi's providers, which of them are subscriptions, and which one new agents use. */
export const providerCatalog = query(() => attempt(() => agentService().providerCatalog()))

/** Confirm a stored credential can authenticate, without returning the secret. */
export const probeCredential = command(Provider, (provider) =>
  attempt(() => agentService().probeCredential(provider)),
)

export const startSubscriptionLogin = command(
  v.object({
    provider: Provider,
    clientId: v.optional(LoginOption),
    clientSecret: v.optional(LoginOption),
    enterpriseDomain: v.optional(LoginOption),
    gateway: v.optional(LoginOption),
    expectedCredentialId: v.optional(v.nullable(CredentialId)),
  }),
  (request) => attempt(() => agentService().startSubscriptionLogin(request)),
)

export const finishSubscriptionLogin = command(
  v.object({
    expectedCredentialId: v.nullable(CredentialId),
    login: v.pipe(v.string(), v.maxLength(8192)),
    callbackUrl: CallbackInput,
  }),
  (request) => attempt(() => agentService().finishSubscriptionLogin(request)),
)

export const revokeReviewedCredential = command(
  v.object({ credentialId: CredentialId, reviewedAgents: v.array(AgentId) }),
  async ({ credentialId, reviewedAgents }) => {
    try {
      return await attempt(() =>
        agentService().revokeReviewedCredential(credentialId, reviewedAgents),
      )
    } finally {
      void credentialCoverage(credentialId).refresh()
    }
  },
)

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

export const audit = query(
  v.object({
    targetId: v.optional(v.pipe(v.string(), v.maxLength(128))),
    before: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  }),
  async (request) =>
    attempt(() =>
      agentService().audit({
        limit: 50,
        ...(request.targetId ? { targetId: request.targetId } : {}),
        ...(request.before ? { before: request.before } : {}),
      }),
    ),
)

export const consistency = query(() =>
  attempt(async () => (await agentService().consistencyReport()) ?? null),
)

export const runConsistency = command(() => attempt(() => agentService().checkConsistency()))
