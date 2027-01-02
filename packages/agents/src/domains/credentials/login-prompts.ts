import type { AuthPrompt } from '@earendil-works/pi-ai'
import type { PromptView } from './login-types.ts'

export function loginCategory(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  const named = /^credential_login: (\w+)$/.exec(message)?.[1]
  if (named) return named
  if (/state mismatch/i.test(message)) return 'state_mismatch'
  if (/missing authorization code|missing code/i.test(message)) return 'missing_code'
  if (/cancel/i.test(message)) return 'sign_in_again'
  if (/timed out|timeout/i.test(message)) return 'expired'
  if (/HTTP 4\d\d|\bstatus[= ]4\d\d|\(4\d\d\)/.test(message)) return 'token_rejected'
  return 'invalid_token_response'
}

export function promptView(prompt: AuthPrompt): PromptView {
  if (prompt.type === 'select')
    return {
      type: prompt.type,
      message: prompt.message,
      options: prompt.options.map((option) => ({ id: option.id, label: option.label })),
    }
  return {
    type: prompt.type,
    message: prompt.message,
    ...(prompt.placeholder ? { placeholder: prompt.placeholder } : {}),
  }
}

/** The Pi choice that can finish in Settings. Browser listeners cannot. */
export function webMethod(provider: string, prompt: AuthPrompt): string | undefined {
  if (prompt.type !== 'select') return undefined
  const preferred =
    provider === 'anthropic'
      ? 'copy_code'
      : provider === 'openai-codex'
        ? 'device_code'
        : provider === 'radius'
          ? 'device-code'
          : undefined
  if (!preferred) return undefined
  return prompt.options.find((option) => option.id === preferred)?.id
}
