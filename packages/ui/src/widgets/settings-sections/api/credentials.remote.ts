import { command, query } from '$app/server'
import * as v from 'valibot'
import { agentService } from '#shared/server/agent-service.server.js'
import { CallbackInput, LoginOption, Provider, Secret } from '../model/inputs.js'
import { AgentId, attempt, CredentialId, RequestId } from './settings-remote-common.js'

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

/** Save or clear the model native web_search uses for one provider. */
export const setProviderSearchModel = command(
  v.object({
    provider: Provider,
    searchModel: v.nullable(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(256))),
  }),
  async (request) => {
    try {
      return await attempt(() => agentService().setProviderSearchModel(request))
    } finally {
      await providerCatalog().refresh()
    }
  },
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
