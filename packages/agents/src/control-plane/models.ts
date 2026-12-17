/** Pi's provider catalog with explicit D1 credentials and no ambient authentication. @module */
import { builtinModels } from '@earendil-works/pi-ai/providers/all'
import { googleAiUltraProvider } from '@earendil-works/pi-ai/providers/google-ai-ultra'
import { registerBunOAuthFlows } from '@earendil-works/pi-ai/bun-oauth'
import { operationSignal, raceWithAbortSignal } from '@earendil-works/pi-ai/utils/abort'
import { ModelsError } from '@earendil-works/pi-ai/models'
import type { AuthOperationOptions, CredentialStore } from '@earendil-works/pi-ai'
import type { Models } from '@earendil-works/pi-ai'

// Pi's public static-loader hook also serves Worker bundles: variable relative imports
// otherwise point into Vite's dependency cache, where the OAuth modules do not exist.
registerBunOAuthFlows()

/** A D1 store can issue request auth without exposing its rotating token to Pi's refresh logic. */
export type AgentCredentialStore = CredentialStore & {
  readOpenAIAuth?: (
    options: AuthOperationOptions & { minOAuthValidityMs?: number },
  ) => Promise<{ apiKey: string; source: 'OAuth' | 'stored credential' }>
}

/**
 * A catalog without a store validates model names but cannot authenticate requests. A non-empty
 * `openaiBaseUrl` (dev/e2e only; see cloudflare.config.ts) routes OpenAI requests there instead
 * of the catalog endpoint.
 */
export function createAgentModels(
  credentials?: AgentCredentialStore,
  openaiBaseUrl?: string,
): Models {
  const models = builtinModels({
    ...(credentials ? { credentials } : {}),
    authContext: { env: async () => undefined, fileExists: async () => false },
  })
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
      // Let Pi apply model headers, but pass only the already-resolved request key, never a grant.
      const result = await resolve({ ...overrides, signal, apiKey: selected.apiKey })
      return result && { ...result, source: selected.source }
    }
  }
  const baseUrl = openaiBaseUrl?.trim()
  const streamSimple = models.streamSimple.bind(models)
  models.streamSimple = (model, context, options) => {
    // Responses' incremental tool declarations cannot retract a tool when the operator disables it.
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
