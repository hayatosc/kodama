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
import { agentService } from '#shared/server/agent-service.server.js'
import { HISTORY_PAGE, isSlug } from '../model/admin.js'
import type { AgentSettings } from '@kodama/agents/protocol'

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

/** Run an `AgentService` call, turning its refusal or failure into a 400 with its message. */
async function attempt<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (failure) {
    error(400, messageOf(failure))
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
    displayName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)),
    slug: v.union([Slug, v.literal('')]),
  }),
  async ({ agentId, displayName, slug }) => {
    const renamed = await attempt(() =>
      agentService().renameAgent(agentId, { displayName, slug: slug === '' ? null : slug }),
    )
    void adminAgents().refresh()
    void agentConfig(agentId).refresh()
    return renamed
  },
)

/** The lifecycle moves the admin page offers. */
const LifecycleAction = v.picklist(['pause', 'resume', 'archive', 'restore', 'delete'])

/** Move an agent through its lifecycle (docs/agents.md — Lifecycle). */
export const moveAgent = command(
  v.object({ agentId: AgentId, action: LifecycleAction }),
  async ({ agentId, action }) => {
    const rpc = agentService()
    const moved = await attempt(() => {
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
    void adminAgents().refresh()
    void agentConfig(agentId).refresh()
    return moved
  },
)

/** A JSON object; `AgentService` validates it as settings. */
const SettingsObject = v.custom<AgentSettings>(
  (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
  'Settings must be a JSON object',
)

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
    const result = await attempt(() =>
      agentService().updateConfig(agentId, {
        requestId,
        expectedVersion,
        settings: settings.output,
        ...(comment ? { comment } : {}),
      }),
    )
    void agentConfig(agentId).refresh()
    void adminAgents().refresh()
    return result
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
    const result = await attempt(() =>
      agentService().rollbackConfig(agentId, {
        requestId,
        toVersion,
        expectedVersion,
      }),
    )
    void agentConfig(agentId).refresh()
    void adminAgents().refresh()
    return result
  },
)

/** Credential metadata; never secrets. */
export const credentials = query(() => attempt(() => agentService().listCredentials()))

/** The agents that select or are granted a credential, before revoking it. */
export const credentialCoverage = query(CredentialId, (credentialId) =>
  attempt(() => agentService().credentialCoverage(credentialId)),
)

/**
 * The reads of {@link credentialCoverage}, {@link adminAgents}, and {@link credentials}, answered to
 * their own call only. A query's refresh can settle with an update another command delivered, so
 * what decides a revocation, or what tells whether one committed, is read this way.
 */
export const readCoverage = command(CredentialId, (credentialId) =>
  attempt(() => agentService().credentialCoverage(credentialId)),
)

/** See {@link readCoverage}. */
export const readAgents = command(() => attempt(() => agentService().listAgents()))

/** See {@link readCoverage}. */
export const readCredentials = command(() => attempt(() => agentService().listCredentials()))

/** Register an API key. The key is written once and never shown again. */
export const registerCredential = command(
  v.object({
    requestId: RequestId,
    provider: v.pipe(v.string(), v.trim(), v.regex(/^[a-z][a-z0-9-]{0,63}$/)),
    secret: v.pipe(v.string(), v.trim(), v.minLength(8), v.maxLength(16_384)),
  }),
  async ({ requestId, provider, secret }) => {
    const registered = await attempt(() =>
      agentService().putCredential({ requestId, provider, secret }),
    )
    void credentials().refresh()
    return registered
  },
)

/**
 * Start signing in with a ChatGPT subscription: the address to open, and the sealed login. With
 * `reauthorizes`, it signs in again for that credential, with the client issued to it.
 */
export const startSubscriptionLogin = command(
  v.object({ provider: v.literal('openai'), reauthorizes: v.optional(CredentialId) }),
  ({ provider, reauthorizes }) =>
    attempt(() => agentService().startSubscriptionLogin(provider, reauthorizes)),
)

/**
 * Register the subscription from the address the browser ended on. With `replaces`, each agent
 * that selected that credential selects the new one if it still selects the old one when the move
 * commits. `moved` lists the agents moved, `skipped` those that chose another credential
 * meanwhile, and `unmoved` those whose move failed; `unmoved` is `undefined` when who selected the
 * old credential could not be read. `accountUnverified` says no agent was moved because the two
 * credentials could not be shown to belong to the same ChatGPT account.
 */
export const finishSubscriptionLogin = command(
  v.object({
    login: v.pipe(v.string(), v.maxLength(4096)),
    callbackUrl: v.pipe(v.string(), v.trim(), v.maxLength(8192)),
    replaces: v.optional(CredentialId),
  }),
  async ({ login, callbackUrl, replaces }) => {
    const rpc = agentService()
    try {
      const credential = await attempt(() => rpc.finishSubscriptionLogin({ login, callbackUrl }))
      const moved: string[] = []
      const skipped: string[] = []
      if (!replaces) return { credential, moved, skipped, unmoved: [], accountUnverified: false }
      let references: string[]
      try {
        references = (await rpc.credentialCoverage(replaces)).references.map((r) => r.agentId)
      } catch {
        return { credential, moved, skipped, unmoved: undefined, accountUnverified: false }
      }
      const unmoved: string[] = []
      for (const [index, agentId] of references.entries()) {
        try {
          const { moved: done } = await rpc.replaceCredential(
            credential.credentialId,
            agentId,
            replaces,
          )
          ;(done ? moved : skipped).push(agentId)
        } catch (failure) {
          // The accounts are compared before any agent moves, so none of them can move.
          if (messageOf(failure).startsWith('credential_conflict: account_unverified'))
            return {
              credential,
              moved,
              skipped,
              unmoved: references.slice(index),
              accountUnverified: true,
            }
          unmoved.push(agentId)
        }
      }
      return { credential, moved, skipped, unmoved, accountUnverified: false }
    } finally {
      void credentials().refresh()
      void adminAgents().refresh()
      if (replaces) void credentialCoverage(replaces).refresh()
    }
  },
)

/** Select a credential in an agent's configuration, or remove it. */
export const assignCredential = command(
  v.object({ credentialId: CredentialId, agentId: AgentId, unassign: v.boolean() }),
  async ({ credentialId, agentId, unassign }) => {
    const rpc = agentService()
    const result = await attempt(() =>
      unassign
        ? rpc.unassignCredential(credentialId, agentId)
        : rpc.assignCredential(credentialId, agentId),
    )
    void credentials().refresh()
    void credentialCoverage(credentialId).refresh()
    void adminAgents().refresh()
    return result
  },
)

/**
 * Revoke a credential; agents that select it stop until they select another. The server refuses
 * when an agent outside `reviewed.references`, those the operator was shown selecting it, selects
 * it, one outside `reviewed.grants` holds a grant, or a granted one outside `reviewed.references`
 * and `reviewed.pending`, those shown as possibly running an older version, has a version it has
 * not applied yet. The list is read again even when the call
 * fails, because the key may already be erased when a later step fails.
 */
export const revokeCredential = command(
  v.object({
    credentialId: CredentialId,
    reviewed: v.object({
      references: v.array(AgentId),
      grants: v.array(AgentId),
      pending: v.array(AgentId),
    }),
  }),
  async ({ credentialId, reviewed }) => {
    try {
      return await attempt(() => agentService().revokeCredential(credentialId, { reviewed }))
    } finally {
      void credentials().refresh()
      void credentialCoverage(credentialId).refresh()
    }
  },
)

/** Daily usage for a UTC day range, grouped one way, one page of groups after `cursor`. */
export const usage = query(
  v.object({
    from: v.pipe(v.string(), v.isoDate()),
    to: v.pipe(v.string(), v.isoDate()),
    groupBy: v.picklist(['day', 'agent', 'credential', 'model']),
    agentId: v.optional(AgentId),
    cursor: v.optional(v.string()),
  }),
  async (request) =>
    attempt(() =>
      agentService().usage({
        from: request.from,
        to: request.to,
        groupBy: request.groupBy,
        limit: 200,
        ...(request.agentId ? { agentId: request.agentId } : {}),
        ...(request.cursor ? { cursor: request.cursor } : {}),
      }),
    ),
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
export const runConsistency = command(async () => {
  const report = await attempt(() => agentService().checkConsistency())
  void consistency().refresh()
  return report
})
