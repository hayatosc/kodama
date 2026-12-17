/**
 * The settings dialog's reads and commands against `AgentService`, as SvelteKit remote functions:
 * agents and their lifecycle, configuration versions, credentials, usage, audit, and the
 * consistency report. `hooks.server.ts` has authenticated the operator; `AgentService` validates
 * every argument again.
 *
 * @module
 */

import { command, query } from '$app/server'
import { error } from '@sveltejs/kit'
import * as v from 'valibot'
import { isServiceRefusal } from '#shared/lib/failure.js'
import { isRecord } from '#shared/lib/record.js'
import { agentService } from '#shared/server/agent-service.server.js'
import { HISTORY_PAGE, isSlug } from '../model/admin.js'
import type { AgentSettings, UsageQuery } from '@kodama/agents/protocol'

const AgentId = v.pipe(v.string(), v.uuid())
const CredentialId = v.pipe(v.string(), v.uuid())
const Version = v.pipe(v.number(), v.integer(), v.minValue(1))
const Slug = v.pipe(v.string(), v.trim(), v.check(isSlug, 'Invalid slug'))
/** One submission's ID, kept by the page across retries so `AgentService` can replay it. */
const RequestId = v.pipe(v.string(), v.uuid())

/** The message of an RPC failure, for the operator; `AgentService` errors never carry secrets. */
function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure)
}

/**
 * Run an `AgentService` call. A refusal becomes a 400 and an unknown outcome a 502, both with
 * the message, so the page can tell "not done" from "may have been done".
 */
async function attempt<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (failure) {
    error(isServiceRefusal(failure) ? 400 : 502, messageOf(failure))
  }
}

/** Every registry row, newest first, with dedicated and deleted agents. */
export const adminAgents = query(() => attempt(() => agentService().listAgents()))

/** One agent's row, its desired configuration, and its versions, newest first. */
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

/** The versions of one agent older than `before`, newest first, a page at a time. */
export const configHistoryPage = query(
  v.object({ agentId: AgentId, before: v.pipe(v.number(), v.integer(), v.minValue(2)) }),
  ({ agentId, before }) =>
    attempt(() => agentService().configHistory(agentId, { before, limit: HISTORY_PAGE })),
)

/** Rename an agent; an empty slug removes it. */
export const renameAgent = command(
  v.object({
    agentId: AgentId,
    displayName: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100))),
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

/** The lifecycle moves the admin page offers. */
const LifecycleAction = v.picklist(['pause', 'resume', 'archive', 'restore', 'delete'])

/** Move an agent through its lifecycle (docs/agents.md — Lifecycle). */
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

/** A JSON object; `AgentService` validates it as settings. */
const SettingsObject = v.custom<AgentSettings>(isRecord, 'Settings must be a JSON object')

/** Write edited settings as a new version on top of `expectedVersion`. */
export const writeConfig = command(
  v.object({
    requestId: RequestId,
    agentId: AgentId,
    expectedVersion: Version,
    settingsJson: v.pipe(v.string(), v.maxLength(200_000)),
    comment: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(200))),
  }),
  async ({ requestId, agentId, expectedVersion, settingsJson, comment }) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(settingsJson)
    } catch (failure) {
      error(400, `Invalid JSON: ${messageOf(failure)}`)
    }
    const settings = v.safeParse(SettingsObject, parsed)
    if (!settings.success) error(400, 'Settings must be a JSON object')
    return attempt(() =>
      agentService().updateConfig(agentId, {
        requestId,
        expectedVersion,
        settings: settings.output,
        ...(comment ? { comment } : {}),
      }),
    )
  },
)

/** Write an earlier version's settings as a new version. */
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

/** Credential metadata; never secrets. */
export const credentials = query(() => attempt(() => agentService().listCredentials()))

/** The agents whose model uses a credential's provider, before revoking it. */
export const credentialCoverage = query(CredentialId, (credentialId) =>
  attempt(() => agentService().credentialCoverage(credentialId)),
)

/**
 * The reads of {@link credentialCoverage} and {@link credentials}, answered to their own call only.
 * A query's refresh can settle with an update another command delivered, so what a revocation
 * confirms, or what tells whether one committed, is read this way.
 */
export const readCoverage = command(CredentialId, (credentialId) =>
  attempt(() => agentService().credentialCoverage(credentialId)),
)

/** See {@link readCoverage}. */
export const readCredentials = command(() => attempt(() => agentService().listCredentials()))

/**
 * Register an API key, replacing the provider's credential. The key is written once and never
 * shown again.
 */
export const registerCredential = command(
  v.object({
    expectedCredentialId: v.nullable(CredentialId),
    requestId: RequestId,
    provider: v.pipe(v.string(), v.trim(), v.regex(/^[a-z][a-z0-9-]{0,63}$/)),
    secret: v.pipe(v.string(), v.trim(), v.minLength(8), v.maxLength(16_384)),
  }),
  (request) => attempt(() => agentService().putCredential(request)),
)

/**
 * Start signing in with a ChatGPT subscription: the address to open, and the sealed login. Signing
 * in again reuses the client issued to the provider's credential.
 */
/** Pi's providers, which of them are subscriptions, and which one new agents use. */
export const providerCatalog = query(() => attempt(() => agentService().providerCatalog()))

/** Confirm a stored credential can authenticate, without returning the secret. */
export const probeCredential = command(
  v.pipe(v.string(), v.trim(), v.regex(/^[a-z][a-z0-9-]{0,63}$/)),
  (provider) => attempt(() => agentService().probeCredential(provider)),
)

export const startSubscriptionLogin = command(
  v.object({
    provider: v.pipe(v.string(), v.trim(), v.regex(/^[a-z][a-z0-9-]{0,63}$/)),
    clientId: v.optional(v.string()),
    clientSecret: v.optional(v.string()),
    enterpriseDomain: v.optional(v.string()),
    gateway: v.optional(v.string()),
  }),
  (request) => attempt(() => agentService().startSubscriptionLogin(request)),
)

/**
 * Register the subscription from the address the browser ended on, replacing the provider's
 * credential.
 */
export const finishSubscriptionLogin = command(
  v.object({
    expectedCredentialId: v.nullable(CredentialId),
    login: v.pipe(v.string(), v.maxLength(8192)),
    callbackUrl: v.pipe(v.string(), v.trim(), v.maxLength(8192)),
  }),
  (request) => attempt(() => agentService().finishSubscriptionLogin(request)),
)

/**
 * Revoke a credential; the agents whose model uses its provider stop until one is registered
 * again. The client rereads the list even on failure: the key may already be erased.
 */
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

/** First page of daily usage for a UTC day range, grouped one way. */
export const usage = query(UsageRange, readUsage)

/** A continuation belongs to the caller that requested it, not a shared query cache entry. */
export const readUsagePage = command(
  v.object({ ...UsageRange.entries, cursor: v.string() }),
  readUsage,
)

/** Management audit, newest first. */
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

/** The latest daily consistency report. */
export const consistency = query(() =>
  attempt(async () => (await agentService().consistencyReport()) ?? null),
)

/** Run the consistency check now. */
export const runConsistency = command(() => attempt(() => agentService().checkConsistency()))
