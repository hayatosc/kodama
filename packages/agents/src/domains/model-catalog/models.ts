import { builtinModels } from '@earendil-works/pi-ai/providers/all'
import { googleAiUltraProvider } from '@earendil-works/pi-ai/providers/google-ai-ultra'
import { registerBunOAuthFlows } from '@earendil-works/pi-ai/bun-oauth'
import { operationSignal, raceWithAbortSignal } from '@earendil-works/pi-ai/utils/abort'
import { ModelsError } from '@earendil-works/pi-ai/models'
import type { AuthOperationOptions, CredentialStore } from '@earendil-works/pi-ai'
import type { Models } from '@earendil-works/pi-ai'

registerBunOAuthFlows()

export type AgentCredentialStore = CredentialStore & {
  readOpenAIAuth?: (
    options: AuthOperationOptions & { minOAuthValidityMs?: number },
  ) => Promise<{ apiKey: string; source: 'OAuth' | 'stored credential' }>
}

/** Pi's installed catalog, without providers Kodama registers itself. */
export function piBuiltinModels(credentials?: AgentCredentialStore) {
  return builtinModels({
    ...(credentials ? { credentials } : {}),
    authContext: { env: async () => undefined, fileExists: async () => false },
  })
}

export function createAgentModels(
  credentials?: AgentCredentialStore,
  openaiBaseUrl?: string,
): Models {
  const models = piBuiltinModels(credentials)
  // Pi leaves this provider out of the builtin list because each app brings its own Google client.
  // Login and refresh use the client stored with the credential, not this placeholder.
  models.setProvider(
    googleAiUltraProvider({ clientId: 'kodama-unconfigured', clientSecret: 'kodama-unconfigured' }),
  )
  const readOpenAIAuth = credentials?.readOpenAIAuth?.bind(credentials)
  if (readOpenAIAuth) {
    const getAuth = models.getAuth.bind(models)
    models.getAuth = async (model, overrides) => {
      const resolve = (options: typeof overrides) =>
        typeof model === 'string' ? getAuth(model, options) : getAuth(model, options)
      const provider = typeof model === 'string' ? model : model.provider
      if (provider !== 'openai' || overrides?.apiKey !== undefined) return resolve(overrides)
      const signal = operationSignal(overrides?.signal)
      const selected = await raceWithAbortSignal(
        readOpenAIAuth({ signal, minOAuthValidityMs: overrides?.minOAuthValidityMs }).catch(
          (cause: unknown) => {
            throw new ModelsError('auth', 'Credential store read failed for openai', { cause })
          },
        ),
        signal,
      )
      const result = await resolve({ ...overrides, signal, apiKey: selected.apiKey })
      return result && { ...result, source: selected.source }
    }
  }
  const baseUrl = openaiBaseUrl?.trim()
  const streamSimple = models.streamSimple.bind(models)
  models.streamSimple = (model, context, options) => {
    if (model.api === 'openai-responses') {
      model = {
        ...model,
        compat: { ...model.compat, supportsAdditionalTools: false, supportsToolSearch: false },
      }
    }
    if (baseUrl && model.provider === 'openai') model = { ...model, baseUrl }
    return streamSimple(model, context, options)
  }
  return models
}
