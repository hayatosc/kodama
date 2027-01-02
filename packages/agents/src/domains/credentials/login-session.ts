/**
 * Web sign-in for Pi subscriptions. An Agent object keeps `oauth.login()` alive across Settings
 * requests and bridges Pi's prompts to the browser. Third-party client ids stay inside Pi.
 * Callback providers paste the redirect Pi asks for, because the operator's browser cannot reach
 * the Worker's loopback listener. Radius always uses Pi's device-code method: its browser method
 * waits on that listener and never offers a paste.
 *
 * @module
 */
import type { AuthInteraction, OAuthCredential } from '@earendil-works/pi-ai'
import { managementDb } from '../registry/db.ts'
import { createAgentModels } from '../model-catalog/models.ts'
import type { ManagementCall } from '../registry/call.ts'
import type { AgentEnv } from '../../env.ts'
import type { CredentialMetadata } from '../../protocol.ts'
import { putCredential } from './management.ts'
import { loginCategory, promptView, webMethod } from './login-prompts.ts'
import { oauthFor, withOperatorFields } from './login-provider.ts'
import { DEVICE_CHECK, type SessionView, type StartInput } from './login-types.ts'

const LOGIN_TTL_MS = 15 * 60_000

interface LoginRuntime {
  env: AgentEnv
  waitUntil(promise: Promise<unknown>): void
  setAlarm(time: number): Promise<void>
  deleteAlarm(): Promise<void>
}

interface PendingPrompt {
  resolve: (value: string) => void
  reject: (error: Error) => void
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** One in-flight Pi login, held by the Agent object named for that login. */
export class LoginHost {
  #abort = new AbortController()
  #pending: PendingPrompt | undefined
  #step = 0
  #keepalive: ReturnType<typeof setInterval> | undefined
  #expected: string | null = null
  #requestId = ''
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
    if (this.#requestId) return this.#wait(this.#step, 8_000)
    this.#requestId = input.requestId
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
    if (this.#view.error) throw new Error(`credential_login: ${this.#view.error}`)
    const before = this.#step
    const pending = this.#pending
    const checking =
      answer === DEVICE_CHECK || (answer === '' && this.#view.prompt?.type !== 'text')
    if (pending && !checking) {
      this.#pending = undefined
      this.#view = { ...this.#view, prompt: undefined }
      pending.resolve(answer)
    }
    const view = await this.#wait(before, checking ? 400 : 20_000)
    if (view.error) throw new Error(`credential_login: ${view.error}`)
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
      this.#nextStep()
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
          this.#nextStep()
        } else if (event.type === 'progress' || event.type === 'info') {
          this.#view = { ...this.#view, progress: event.message }
        }
      },
      prompt: (prompt) => {
        const chosen = webMethod(this.#view.provider, prompt)
        if (chosen) return Promise.resolve(chosen)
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
          this.#nextStep()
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
      this.#step === after &&
      !this.#view.error &&
      !this.#view.credential &&
      Date.now() < deadline
    )
      await sleep(20)
    return this.#view
  }

  #nextStep(): void {
    this.#step += 1
  }

  #fail(category: string): void {
    this.#view = { ...this.#view, error: category }
    this.#pending?.reject(new Error('Login cancelled'))
    this.#pending = undefined
    this.#nextStep()
  }

  #stop(): void {
    if (this.#keepalive) clearInterval(this.#keepalive)
    this.#keepalive = undefined
    this.#abort.abort()
  }
}
