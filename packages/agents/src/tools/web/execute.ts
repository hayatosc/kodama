import { AgentDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Harness, SubmissionId } from '@earendil-works/pi-durable'
import type { RecordChat } from '../../agent/local-db/chat.repository.ts'
import type { CredentialStore } from '@earendil-works/pi-ai'
import type { Context } from '@earendil-works/chord/context'
import { deadline } from '../../lib/deadline.ts'
import type { AgentSettings } from '../../protocol.ts'
import type { ObserveCredential } from '../../credentials/store.service.ts'
import { createAgentModels } from '../../control-plane/models.ts'
import type { LocalDb } from '../../agent/local-db/local.ts'
import { admitWeb, grantUrls } from '../../agent/local-db/external-data.repository.ts'
import { containsUrl, normalizeQuery, normalizeUrl } from './url.ts'
import {
  chooseSearchModel,
  nativeSearch,
  nativeSearchProviders,
  requireSearchCredential,
  searchAcceptsSubscription,
  searchRoute,
  type NativeSearchDiagnostics,
} from './search.ts'
import { keylessSearch } from './providers/keyless.ts'
import type { KeylessAttempt, KeylessProvider, ProviderState } from './providers/keyless.ts'
import type { ReadPdf } from '../pdf/read.ts'
import { fetchPage } from './fetch.ts'
import { externalEnvelope, searchHomepages } from './search-result.ts'

export const webLimits = {
  concurrency: 5,
  keylessConcurrency: 1,
  maxQueued: 32,
  queueTimeoutMs: 60_000,
  searchesPerMinute: 40,
  fetchesPerMinute: 60,
  nativeTimeoutMs: 60_000,
  xaiTimeoutMs: 120_000,
  pageOrKeylessTimeoutMs: 15_000,
} as const

interface WebState {
  waiting: Set<() => boolean>
  inFlight: number
  keylessInFlight: number
  searchAdmissions: number[]
  fetchAdmissions: number[]
  keylessAttempts: number[]
  providers: Map<KeylessProvider, ProviderState>
  sessionId?: string
}

export function createWebState(): WebState {
  return {
    waiting: new Set(),
    inFlight: 0,
    keylessInFlight: 0,
    searchAdmissions: [],
    fetchAdmissions: [],
    keylessAttempts: [],
    providers: new Map(),
  }
}

function pruneWindow(timestamps: number[], cutoff: number): void {
  let expired = 0
  while (expired < timestamps.length && (timestamps[expired] ?? 0) < cutoff) expired++
  if (expired > 0) timestamps.splice(0, expired)
}

function available(state: WebState, keyless: boolean) {
  return (
    state.inFlight < webLimits.concurrency &&
    (!keyless || state.keylessInFlight < webLimits.keylessConcurrency)
  )
}

function occupy(state: WebState, keyless: boolean) {
  state.inFlight++
  if (keyless) state.keylessInFlight++
  let released = false
  return () => {
    if (released) return
    released = true
    state.inFlight--
    if (keyless) state.keylessInFlight--
    // Skip keyless waiters when only a general-purpose slot is available.
    for (const wake of state.waiting) if (wake()) break
  }
}

export async function reserveWeb(state: WebState, keyless: boolean, signal: AbortSignal) {
  signal.throwIfAborted()
  if (available(state, keyless)) return occupy(state, keyless)
  if (state.waiting.size >= webLimits.maxQueued) throw new Error('busy')
  return new Promise<() => void>((resolve, reject) => {
    const cancel = () => {
      state.waiting.delete(wake)
      reject(signal.reason)
    }
    const wake = () => {
      if (!available(state, keyless)) return false
      signal.removeEventListener('abort', cancel)
      state.waiting.delete(wake)
      resolve(occupy(state, keyless))
      return true
    }
    signal.addEventListener('abort', cancel, { once: true })
    state.waiting.add(wake)
  })
}

export function checkAdmissionRate(
  state: WebState,
  tool: 'web_search' | 'web_fetch',
  now = Date.now(),
): void {
  const window = tool === 'web_search' ? state.searchAdmissions : state.fetchAdmissions
  pruneWindow(window, now - 60_000)
  if (
    window.length >=
    (tool === 'web_search' ? webLimits.searchesPerMinute : webLimits.fetchesPerMinute)
  )
    throw new Error('rate_limited')
}

export function recordAdmission(
  state: WebState,
  tool: 'web_search' | 'web_fetch',
  now = Date.now(),
): void {
  const window = tool === 'web_search' ? state.searchAdmissions : state.fetchAdmissions
  window.push(now)
}

export function searchProviderState(
  state: WebState,
  provider: KeylessProvider,
): ProviderState | undefined {
  return state.providers.get(provider)
}

function checkSearchAttemptRate(state: WebState, now: number): void {
  pruneWindow(state.keylessAttempts, now - 60_000)
  if (state.keylessAttempts.length >= 10) throw new Error('rate_limited')
}

export function startSearchAttempt(state: WebState, now = Date.now()): void {
  checkSearchAttemptRate(state, now)
  state.keylessAttempts.push(now)
}

export function finishSearchAttempt(
  state: WebState,
  attempt: KeylessAttempt,
  next: ProviderState | undefined,
): void {
  if (next) state.providers.set(attempt.provider, next)
}

function requireWebEnabled(
  settings: AgentSettings | undefined,
  tool: string,
  refusal: string | undefined,
): void {
  if (refusal) throw new Error('agent_restricted')
  if (!settings?.tools.includes(tool)) throw new Error('tool_disabled')
  if (settings.toolPolicy?.[tool] === 'deny') throw new Error('tool_denied')
}

const errors = new Set([
  'untrusted_context',
  'unverified_url',
  'query_contains_url',
  'busy',
  'rate_limited',
  'tool_disabled',
  'tool_denied',
  'agent_restricted',
  'unsupported_credential_kind',
  'credential_unavailable',
  'provider_rate_limited',
  'provider_failed',
  'provider_response_invalid',
  'search_not_performed',
  'search_rate_limited',
  'unsupported_content_type',
  'unreadable_pdf',
  'pdf_timeout',
  'empty_extraction',
  'redirect_loop',
  'too_many_redirects',
  'invalid_redirect',
  'redirect_downgrade',
  'fetch_failed',
  'page_refused',
  'response_too_large',
  'unsupported_charset',
  'invalid_encoding',
  'invalid_max_chars',
  'invalid_query',
  'invalid_url',
  'result_too_large',
])

const hints: Partial<Record<string, string>> = {
  unverified_url:
    'Use an exact URL from the owner, web_search sources or homepages, or fetched links. For a domain, start at its listed HTTPS homepage and follow its links.',
  page_refused:
    'This site does not let automated readers in. Do not try its other pages: answer from the search results or use another site. When the owner gave you this page, say that you could not open it and what your answer is based on.',
  query_contains_url:
    'A search query may not contain a URL. Search with words instead, or fetch a URL from earlier results.',
}

export function webFailure(error: unknown, signal?: AbortSignal): string {
  if (error instanceof DOMException && error.name === 'TimeoutError') return 'timeout'
  if (signal?.aborted)
    return signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
      ? 'timeout'
      : 'aborted'
  return error instanceof Error && errors.has(error.message) ? error.message : 'web_failed'
}

export interface WebConversation {
  root: string
  model: (context: Context) => Promise<{ provider: string; modelId: string } | undefined>
}

export function directConversation(harness: Harness): WebConversation {
  return {
    root: String(ROOT_CONVERSATION_ID),
    model: async (context) =>
      (await harness.snapshot(AgentDoc, ROOT_CONVERSATION_ID, context))?.model,
  }
}

async function subscriptionBlocksSearch(
  credentials: CredentialStore,
  provider: string,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  if (searchAcceptsSubscription(provider)) return false
  return (await credentials.list({ signal })).some(
    (credential) => credential.providerId === provider && credential.type === 'oauth',
  )
}

export async function executeWeb(
  local: LocalDb,
  webState: WebState,
  conversation: WebConversation,
  settings: () => Promise<AgentSettings | undefined>,
  scoped: (observe: ObserveCredential) => CredentialStore,
  serial: <T>(operation: () => Promise<T>) => Promise<T>,
  refusal: () => string | undefined,
  readPdf: ReadPdf,
  tool: 'web_search' | 'web_fetch',
  argument: string,
  context: Context,
  maximum?: number,
  trace?: {
    agentId: string
    recordChat: RecordChat
    taskId?: number
    submissionIds?: readonly SubmissionId[]
  },
  searchModelFor?: (provider: string) => Promise<string | null>,
): Promise<string> {
  const startedAt = Date.now()
  const diagnostics: NativeSearchDiagnostics = {}
  let failure: string | undefined
  let routeKind: 'native' | 'keyless' | 'page' | undefined
  let credentialKind: 'oauth_subscription' | 'api_key' | undefined
  let sourceCount: number | undefined
  let failureSignal = context.abortSignal
  let admitted = false
  let credentialRefusal: string | undefined
  let releaseSlot: (() => void) | undefined
  let usedModel: string | undefined
  try {
    context.abortSignal?.throwIfAborted()
    const normalized = tool === 'web_search' ? normalizeQuery(argument) : normalizeUrl(argument)
    if (maximum !== undefined && (!Number.isInteger(maximum) || maximum < 1000 || maximum > 20000))
      throw new Error('invalid_max_chars')
    const applied = await settings()
    requireWebEnabled(applied, tool, refusal())
    const selected = await conversation.model(context)
    const credentials = scoped((selection) => {
      if (route) {
        credentialKind = selection.kind
        try {
          requireSearchCredential(route, selection.kind)
        } catch {
          credentialRefusal = 'unsupported_credential_kind'
          throw new Error(credentialRefusal)
        }
      }
    })
    const models = createAgentModels(credentials)
    let model = selected && models.getModel(selected.provider, selected.modelId)
    if (!model) throw new Error('web_failed')
    const searchMode =
      tool === 'web_search' &&
      searchRoute(model, applied?.webSearchRoute) &&
      (await subscriptionBlocksSearch(credentials, model.provider, context.abortSignal))
        ? 'keyless'
        : applied?.webSearchRoute
    if (
      tool === 'web_search' &&
      searchMode !== 'keyless' &&
      searchModelFor &&
      nativeSearchProviders().includes(model.provider)
    ) {
      context.abortSignal?.throwIfAborted()
      let configured: string | null = null
      try {
        configured = await searchModelFor(model.provider)
      } catch {
        configured = null
      }
      context.abortSignal?.throwIfAborted()
      model = chooseSearchModel(
        model,
        configured,
        (provider, id) => models.getModel(provider, id),
        searchMode,
      )
    }
    const route = tool === 'web_search' ? searchRoute(model, searchMode) : undefined
    if (route) usedModel = model.id
    routeKind = tool === 'web_fetch' ? 'page' : route ? 'native' : 'keyless'
    // Native providers generate an answer after retrieval, unlike keyless search and page fetches.
    const budget =
      route?.provider === 'xai'
        ? webLimits.xaiTimeoutMs
        : route
          ? webLimits.nativeTimeoutMs
          : webLimits.pageOrKeylessTimeoutMs
    using queue = deadline(webLimits.queueTimeoutMs, context.abortSignal)
    failureSignal = queue.signal
    // Waiting inside serial would block the active requests' admission checks.
    releaseSlot = await reserveWeb(webState, tool === 'web_search' && !route, queue.signal)
    using limit = deadline(budget, context.abortSignal)
    const signal = limit.signal
    failureSignal = signal
    requireWebEnabled(await settings(), tool, refusal())
    signal.throwIfAborted()
    const admit = async (attemptSignal?: AbortSignal) =>
      serial(async () => {
        signal.throwIfAborted()
        requireWebEnabled(await settings(), tool, refusal())
        attemptSignal?.throwIfAborted()
        if (attemptSignal) checkSearchAttemptRate(webState, Date.now())
        if (!admitted) {
          const currentSettings = await settings()
          signal.throwIfAborted()
          attemptSignal?.throwIfAborted()
          requireWebEnabled(currentSettings, tool, refusal())
          if (tool === 'web_search' && containsUrl(normalized))
            throw new Error('query_contains_url')
          const now = Date.now()
          checkAdmissionRate(webState, tool, now)
          admitWeb(local, { root: conversation.root, tool, argument: normalized })
          recordAdmission(webState, tool, now)
          admitted = true
        }
        signal.throwIfAborted()
        if (attemptSignal) {
          attemptSignal.throwIfAborted()
          startSearchAttempt(webState)
        }
      })
    if (tool === 'web_fetch') {
      const result = await fetchPage(normalized, readPdf, maximum, signal, async () => {
        await admit()
      })
      const output = externalEnvelope(tool, normalized, result)
      grantUrls(local, conversation.root, 'page', result.links)
      return output
    }
    const auth = route ? await models.getAuth(model, { signal }) : undefined
    signal.throwIfAborted()
    if (route && !auth?.auth.apiKey) throw new Error('credential_unavailable')
    const result =
      route && auth?.auth.apiKey
        ? await nativeSearch(
            route,
            model,
            normalized,
            auth.auth.apiKey,
            signal,
            async () => {
              await admit()
            },
            diagnostics,
          )
        : await keylessSearch(
            normalized,
            signal,
            (provider) => searchProviderState(webState, provider),
            async (_provider, attemptSignal) => admit(attemptSignal),
            (attempt, next) => finishSearchAttempt(webState, attempt, next),
            webState.sessionId,
          )
    if (result.result === undefined) {
      failure = result.error
      return JSON.stringify({
        error: result.error,
        retryAt: result.retryAt,
        triedProviders: result.attempts.map((attempt) => attempt.provider),
      })
    }
    sourceCount = result.result.sources.length
    if ('sessionId' in result && result.sessionId) webState.sessionId = result.sessionId
    const homepages = searchHomepages(result.result)
    const output = externalEnvelope(tool, normalized, {
      ...result.result,
      ...(homepages.length && { homepages }),
      provider: result.provider,
      model: result.model,
      api: result.api,
      fetchedAt: result.fetchedAt,
    })
    grantUrls(local, conversation.root, 'search', [
      ...result.result.sources.map((source) => source.url),
      ...homepages,
    ])
    return output
  } catch (error) {
    failure = credentialRefusal ?? webFailure(error, failureSignal)
    if (failure === 'busy')
      return JSON.stringify({
        error: failure,
        retryable: true,
        scope: 'web',
        concurrencyLimit: webLimits.concurrency,
      })
    const hint = hints[failure]
    return JSON.stringify(hint ? { error: failure, hint } : { error: failure })
  } finally {
    releaseSlot?.()
    const step = {
      message: 'chat.web',
      taskId: trace?.taskId,
      tool,
      route: routeKind,
      credentialKind,
      ...(usedModel ? { model: usedModel } : {}),
      admitted,
      ...diagnostics,
      sourceCount,
      outcome: failure ?? 'success',
      durationMs: Date.now() - startedAt,
    } as const
    if (trace?.submissionIds) trace.recordChat(trace.submissionIds, step)
    const event = { ...step, agentId: trace?.agentId, submissionIds: trace?.submissionIds }
    if (failure) console.warn(event)
    else console.info(event)
  }
}
