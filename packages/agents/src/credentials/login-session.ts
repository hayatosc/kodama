/**
 * Web sign-in for Pi subscriptions. An Agent object keeps `oauth.login()` alive across Settings
 * requests and bridges Pi's prompts to the browser. Third-party client ids stay inside Pi.
 * Callback providers paste the redirect Pi asks for, because the operator's browser cannot reach
 * the Worker's loopback listener. Radius always uses Pi's device-code method: its browser method
 * waits on that listener and never offers a paste.
 *
 * @module
 */
import type { AuthInteraction, AuthPrompt, OAuthCredential } from '@earendil-works/pi-ai'
import { googleAiUltraProvider } from '@earendil-works/pi-ai/providers/google-ai-ultra'
import { radiusProvider } from '@earendil-works/pi-ai/providers/radius'
import { managementDb } from '../control-plane/db.ts'
import { createAgentModels } from '../control-plane/models.ts'
import type { ManagementCall } from '../control-plane/workflows/agents.service.ts'
import type { AgentEnv } from '../env.ts'
import { isRecord } from '../lib/record.ts'
import type { CredentialMetadata, SubscriptionLoginStart } from '../protocol.ts'
import { putCredential } from './management.service.ts'
import { SEAL_INFO, seal } from './login-seal.ts'
import { isOAuthProvider } from './provider-catalog.ts'

const LOGIN_TTL_MS = 15 * 60_000
const SEAL_KIND = 'pi'
const RADIUS_DEFAULT_GATEWAY = 'https://radius.pi.dev'
export const LOGIN_OBJECT_PREFIX = 'login:'
const DEVICE_POLL = 'device'

interface LoginRuntime {
  env: AgentEnv
  waitUntil(promise: Promise<unknown>): void
  setAlarm(time: number): Promise<void>
  deleteAlarm(): Promise<void>
}

export interface PiLoginOptions {
  clientId?: string
  clientSecret?: string
  enterpriseDomain?: string
  gateway?: string
  expectedCredentialId?: string | null
}

interface PromptView {
  type: 'text' | 'secret' | 'select' | 'manual_code'
  message: string
  placeholder?: string
  options?: { id: string; label: string }[]
}

interface SessionView {
  provider: string
  mode: 'redirect' | 'device' | 'prompt'
  authorizationUrl: string
  userCode?: string
  progress?: string
  prompt?: PromptView
  expiresAt: number
  credential?: CredentialMetadata
  error?: string
}

export interface StartInput {
  provider: string
  requestId: string
  installId: string
  expectedCredentialId: string | null
  clientId?: string
  clientSecret?: string
  enterpriseDomain?: string
  gateway?: string
}

interface PendingPrompt {
  resolve: (value: string) => void
  reject: (error: Error) => void
}

function loginCategory(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  const named = /^credential_login: (\w+)$/.exec(message)?.[1]
  if (named) return named
  if (message === 'credential_changed') return message
  if (/state mismatch/i.test(message)) return 'state_mismatch'
  if (/missing authorization code|missing code/i.test(message)) return 'missing_code'
  if (/invalid github enterprise/i.test(message)) return 'invalid_domain'
  if (/access_denied|\bdenied\b/i.test(message)) return 'authorization_rejected'
  if (/cancel/i.test(message)) return 'sign_in_again'
  if (/timed out|timeout|expired/i.test(message)) return 'expired'
  if (/HTTP 4\d\d|\bstatus[= ]4\d\d|\(4\d\d\)/.test(message)) return 'token_rejected'
  return 'invalid_token_response'
}

function loginError(category: string): Error {
  return new Error(category === 'credential_changed' ? category : `credential_login: ${category}`)
}

function promptView(prompt: AuthPrompt): PromptView {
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

/** The answer Settings already has: a choice that can finish there, or the domain entered. */
function knownAnswer(
  provider: string,
  prompt: AuthPrompt,
  enterpriseDomain: string,
): string | undefined {
  if (provider === 'github-copilot' && prompt.type === 'text') return enterpriseDomain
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

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** Pi omits the operator's own client and gateway. Vault storage and refresh need them. */
function withOperatorFields(input: StartInput, credential: OAuthCredential): OAuthCredential {
  if (input.provider === 'google-ai-ultra') {
    const clientId = text(input.clientId)
    const clientSecret = text(input.clientSecret)
    if (!clientId || !clientSecret) throw new Error('credential_login: missing_client')
    return { ...credential, clientId, clientSecret }
  }
  if (input.provider === 'radius') return { ...credential, gateway: radiusGateway(input) }
  return credential
}

function radiusGateway(input: StartInput): string {
  const gateway = text(input.gateway) ?? RADIUS_DEFAULT_GATEWAY
  let url: URL
  try {
    url = new URL(gateway)
  } catch {
    throw new Error('credential_login: invalid_url')
  }
  if (url.protocol !== 'https:') throw new Error('credential_login: invalid_url')
  return gateway
}

async function oauthFor(input: StartInput) {
  if (input.provider === 'google-ai-ultra') {
    const clientId = text(input.clientId)
    const clientSecret = text(input.clientSecret)
    if (!clientId || !clientSecret) throw new Error('credential_login: missing_client')
    const oauth = googleAiUltraProvider({ clientId, clientSecret }).auth.oauth
    if (!oauth) throw new Error('credential_login: unsupported_provider')
    return oauth
  }
  if (input.provider === 'radius') {
    const oauth = radiusProvider({ gateway: radiusGateway(input) }).auth.oauth
    if (!oauth) throw new Error('credential_login: unsupported_provider')
    return oauth
  }
  const oauth = createAgentModels()
    .getProviders()
    .find((provider) => provider.id === input.provider)?.auth.oauth
  if (!oauth) throw new Error('credential_login: unsupported_provider')
  return oauth
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** One in-flight Pi login, held by the Agent object named for that login. */
export class LoginHost {
  #abort = new AbortController()
  #pending: PendingPrompt | undefined
  #version = 0
  #keepalive: ReturnType<typeof setInterval> | undefined
  #expected: string | null = null
  #requestId = ''
  #enterpriseDomain = ''
  #answering = false
  readonly #runtime: LoginRuntime
  #view: SessionView = {
    provider: '',
    mode: 'prompt',
    authorizationUrl: '',
    expiresAt: 0,
  }

  constructor(runtime: LoginRuntime) {
    this.#runtime = runtime
  }

  async start(input: StartInput): Promise<SessionView> {
    if (this.#requestId) return this.#wait(this.#version, 8_000)
    this.#requestId = input.requestId
    this.#enterpriseDomain = text(input.enterpriseDomain) ?? ''
    this.#expected = input.expectedCredentialId
    this.#view = {
      provider: input.provider,
      mode: 'prompt',
      authorizationUrl: '',
      expiresAt: Date.now() + LOGIN_TTL_MS,
    }
    await this.#runtime.setAlarm(Date.now() + LOGIN_TTL_MS)
    this.#keepalive = setInterval(() => undefined, 5_000)
    this.#runtime.waitUntil(this.#run(input))
    return this.#wait(0, 8_000)
  }

  async submit(answer: string): Promise<SessionView> {
    if (!this.#requestId) throw new Error('credential_login: invalid_login')
    if (this.#view.credential) return this.#view
    if (this.#view.error) throw loginError(this.#view.error)
    if (answer === DEVICE_POLL) {
      const view = await this.#wait(this.#version, 400)
      if (view.error) throw loginError(view.error)
      if (!view.credential && !view.prompt) throw new Error('credential_login: pending')
      return view
    }
    if (this.#pending) {
      const pending = this.#pending
      this.#pending = undefined
      this.#view = { ...this.#view, prompt: undefined }
      this.#answering = true
      pending.resolve(answer)
    }
    if (this.#answering) await this.#wait(this.#version, 20_000)
    const view = this.#view
    if (view.error) throw loginError(view.error)
    if (this.#answering) throw new Error('credential_login: in_progress')
    return view
  }

  async status(): Promise<SessionView> {
    if (!this.#requestId) throw new Error('credential_login: invalid_login')
    return this.#view
  }

  async alarm(): Promise<void> {
    this.#stop()
    if (!this.#view.credential) this.#fail('expired')
  }

  async #run(input: StartInput): Promise<void> {
    try {
      const oauth = await oauthFor(input)
      const credential = await oauth.login(this.#interaction(), {
        agentName: 'kodama',
        getDeviceId: () => input.installId,
      })
      if (credential.type !== 'oauth') throw new Error('Invalid subscription credential')
      const saved = await this.#store(input, credential)
      this.#view = { ...this.#view, credential: saved, prompt: undefined }
      this.#bump()
    } catch (error) {
      if (!this.#view.credential) this.#fail(loginCategory(error))
    } finally {
      this.#stop()
      await this.#runtime.deleteAlarm()
    }
  }

  #interaction(): AuthInteraction & { signal: AbortSignal } {
    return {
      signal: this.#abort.signal,
      notify: (event) => {
        if (event.type === 'auth_url') {
          this.#view = {
            ...this.#view,
            authorizationUrl: event.url,
            mode: this.#view.userCode ? 'device' : 'redirect',
          }
        } else if (event.type === 'device_code') {
          this.#view = {
            ...this.#view,
            userCode: event.userCode,
            authorizationUrl: event.verificationUri,
            mode: 'device',
          }
        } else if (event.type === 'progress' || event.type === 'info') {
          this.#view = { ...this.#view, progress: event.message }
          return
        }
        this.#bump()
      },
      prompt: (prompt) => {
        const chosen = knownAnswer(this.#view.provider, prompt, this.#enterpriseDomain)
        if (chosen !== undefined) return Promise.resolve(chosen)
        return new Promise((resolve, reject) => {
          if (prompt.signal?.aborted) {
            reject(new Error('Login cancelled'))
            return
          }
          const pending: PendingPrompt = {
            resolve: (value) => {
              prompt.signal?.removeEventListener('abort', onAbort)
              resolve(value)
            },
            reject,
          }
          const onAbort = () => {
            if (this.#pending === pending) this.#pending = undefined
            reject(new Error('Login cancelled'))
          }
          prompt.signal?.addEventListener('abort', onAbort, { once: true })
          this.#pending = pending
          this.#view = {
            ...this.#view,
            prompt: promptView(prompt),
            mode: prompt.type === 'manual_code' ? 'redirect' : 'prompt',
          }
          this.#bump()
        })
      },
    }
  }

  async #store(input: StartInput, credential: OAuthCredential): Promise<CredentialMetadata> {
    const call: ManagementCall = {
      db: managementDb(this.#runtime.env.MANAGEMENT_DB),
      env: this.#runtime.env,
      models: createAgentModels(),
      now: Date.now(),
      source: 'operator',
    }
    return putCredential(call, this.#runtime.env, {
      provider: input.provider,
      requestId: input.requestId,
      kind: 'oauth_subscription',
      secret: JSON.stringify(withOperatorFields(input, credential)),
      expectedCredentialId: this.#expected,
    })
  }

  async #wait(after: number, budgetMs: number): Promise<SessionView> {
    const deadline = Date.now() + budgetMs
    while (
      this.#version === after &&
      !this.#view.error &&
      !this.#view.credential &&
      Date.now() < deadline
    )
      await sleep(20)
    return this.#view
  }

  #bump(): void {
    this.#answering = false
    this.#version += 1
  }

  #fail(category: string): void {
    this.#view = { ...this.#view, error: category }
    this.#pending?.reject(new Error('Login cancelled'))
    this.#pending = undefined
    this.#bump()
  }

  #stop(): void {
    if (this.#keepalive) clearInterval(this.#keepalive)
    this.#keepalive = undefined
    this.#abort.abort()
  }
}

function session(env: Pick<AgentEnv, 'AGENTS'>, loginId: string) {
  return env.AGENTS.get(env.AGENTS.idFromName(`${LOGIN_OBJECT_PREFIX}${loginId}`))
}

function published(view: SessionView, login: string): SubscriptionLoginStart {
  return {
    provider: view.provider,
    mode: view.mode,
    authorizationUrl: view.authorizationUrl,
    ...(view.userCode ? { userCode: view.userCode } : {}),
    ...(view.prompt ? { prompt: view.prompt } : {}),
    ...(view.progress ? { progress: view.progress } : {}),
    login,
    expiresAt: view.expiresAt,
  }
}

/** Start Pi's login for `provider` and return the first prompt or device code. */
export async function beginPiSubscriptionLogin(
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1' | 'AGENTS'>,
  provider: string,
  installId: string,
  options: PiLoginOptions,
): Promise<SubscriptionLoginStart> {
  if (!isOAuthProvider(provider) || provider === 'openai')
    throw new Error('credential_login: unsupported_provider')
  const requestId = crypto.randomUUID()
  const loginId = crypto.randomUUID()
  const view = await session(env, loginId).beginLogin({
    provider,
    requestId,
    installId,
    expectedCredentialId: options.expectedCredentialId ?? null,
    ...(options.clientId ? { clientId: options.clientId } : {}),
    ...(options.clientSecret ? { clientSecret: options.clientSecret } : {}),
    ...(options.enterpriseDomain ? { enterpriseDomain: options.enterpriseDomain } : {}),
    ...(options.gateway ? { gateway: options.gateway } : {}),
  })
  if (view.error) throw loginError(view.error)
  const login = await seal(
    JSON.stringify({ kind: SEAL_KIND, loginId }),
    SEAL_INFO,
    env.CREDENTIAL_KEK_V1,
  )
  return published(view, login)
}

export async function readPiLoginId(payload: unknown): Promise<string | undefined> {
  if (!isRecord(payload) || payload.kind !== SEAL_KIND || typeof payload.loginId !== 'string')
    return undefined
  return payload.loginId
}

/** Submit a prompt answer, or check a device login, and return the next step or the credential. */
export async function advancePiSubscriptionLogin(
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1' | 'AGENTS'>,
  loginId: string,
  answer: string,
): Promise<CredentialMetadata | SubscriptionLoginStart> {
  const view = await session(env, loginId).submitLogin(answer)
  if (view.credential) return view.credential
  const login = await seal(
    JSON.stringify({ kind: SEAL_KIND, loginId }),
    SEAL_INFO,
    env.CREDENTIAL_KEK_V1,
  )
  return published(view, login)
}
