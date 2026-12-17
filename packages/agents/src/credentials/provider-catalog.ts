/**
 * The installed Pi catalog's providers and which of them can sign in with a subscription.
 * The OAuth set is Pi 1.10.0's bundled flows (`registerBunOAuthFlows`), plus Google AI Ultra,
 * which Pi ships as a provider the app registers with its own desktop client.
 *
 * @module
 */
import type { Models } from '@earendil-works/pi-ai'
import type { ProviderCatalogEntry } from '../protocol.ts'
import { createAgentModels } from '../control-plane/models.ts'

/**
 * How the settings UI finishes a sign-in. `client` is a loopback redirect that also needs the
 * operator's own OAuth client (Google AI Ultra).
 */
export const OAUTH_FLOWS = {
  anthropic: 'redirect',
  openai: 'redirect',
  'openai-codex': 'device',
  'github-copilot': 'device',
  openrouter: 'redirect',
  'kimi-coding': 'device',
  meta: 'device',
  xai: 'device',
  'google-ai-ultra': 'client',
  radius: 'device',
} as const

export type OAuthFlow = (typeof OAUTH_FLOWS)[keyof typeof OAUTH_FLOWS]

/** Whether `provider` is one of Pi's subscription logins, including ChatGPT. */
export function isOAuthProvider(provider: string): provider is keyof typeof OAUTH_FLOWS {
  return Object.hasOwn(OAUTH_FLOWS, provider)
}

/** Provider ids that accept `models.login(..., 'oauth')` or the settings sign-in. */
export function subscriptionProviderIds(models: Models = createAgentModels()): string[] {
  return listProviderCatalog(models).flatMap((entry) => (entry.oauth ? [entry.id] : []))
}

/** API-key providers in the installed catalog. Bootstrap refuses anything else. */
export function apiKeyProviderIds(models: Models = createAgentModels()): string[] {
  return listProviderCatalog(models).flatMap((entry) => (entry.apiKey ? [entry.id] : []))
}

/** Every built-in provider, with the auth methods Pi actually advertises. */
export function listProviderCatalog(models: Models = createAgentModels()): ProviderCatalogEntry[] {
  return models
    .getProviders()
    .map((provider) => {
      const oauth = provider.auth.oauth
      const flow = isOAuthProvider(provider.id) ? OAUTH_FLOWS[provider.id] : undefined
      return {
        id: provider.id,
        name: provider.name,
        modelCount: provider.getModels().length,
        apiKey: provider.auth.apiKey !== undefined,
        ...(oauth && flow
          ? {
              oauth: {
                name: oauth.name,
                subscription: oauth.isSubscription === true,
                label: oauth.loginLabel ?? oauth.name,
                flow,
              },
            }
          : {}),
      }
    })
    .toSorted((a, b) => a.name.localeCompare(b.name))
}
