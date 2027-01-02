import { AgentDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Harness, SubmissionId } from '@earendil-works/pi-durable'
import type { RecordChat } from '../../object-storage/chat.ts'
import type { CredentialStore } from '@earendil-works/pi-ai'
import type { Context } from '@earendil-works/chord/context'
import { deadline } from '../../../shared/deadline.ts'
import type { AgentSettings } from '../../../protocol.ts'
import type { ObserveCredential } from '../../credentials/store.ts'
import { createAgentModels } from '../../model-catalog/models.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { admitWeb, grantUrls } from '../../object-storage/known-urls.ts'
import { containsUrl, normalizeQuery, normalizeUrl } from '../../../shared/http/url.ts'
import {
  chooseSearchModel,
  nativeSearch,
  nativeSearchProviders,
  requireSearchCredential,
  searchRoute,
  type NativeSearchDiagnostics,
} from './search.ts'
import { keylessSearch } from './providers/keyless.ts'
import {
  checkAdmissionRate,
  checkSearchAttemptRate,
  finishSearchAttempt,
  recordAdmission,
  reserveWeb,
  searchProviderState,
  startSearchAttempt,
  webLimits,
  type WebState,
} from './state.ts'
import { webFailure, webFailureHint } from './failure.ts'
import { fetchPage } from './fetch.ts'
import { externalEnvelope, searchHomepages } from './search-result.ts'

function requireWebEnabled(
  settings: AgentSettings | undefined,
  tool: string,
  refusal: string | undefined,
): void {
  if (refusal) throw new Error('agent_restricted')
  if (!settings?.tools.includes(tool)) throw new Error('tool_disabled')
  if (settings.toolPolicy?.[tool] === 'deny') throw new Error('tool_denied')
}

export async function executeWeb(
  local: LocalDb,
  webState: WebState,
  harness: Harness,
  settings: () => Promise<AgentSettings | undefined>,
  scoped: (observe: ObserveCredential) => CredentialStore,
  serial: <T>(operation: () => Promise<T>) => Promise<T>,
  refusal: () => string | undefined,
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
    const state = await harness.snapshot(AgentDoc, ROOT_CONVERSATION_ID, context)
    const models = createAgentModels(
      scoped((selection) => {
        if (route) {
          credentialKind = selection.kind
          try {
            requireSearchCredential(route, selection.kind)
          } catch {
            credentialRefusal = 'unsupported_credential_kind'
            throw new Error(credentialRefusal)
          }
        }
      }),
    )
    let model = state?.model
      ? models.getModel(state.model.provider, state.model.modelId)
      : undefined
    if (!model) throw new Error('web_failed')
    if (
      tool === 'web_search' &&
      applied?.webSearchRoute !== 'keyless' &&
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
        applied?.webSearchRoute,
      )
    }
    const route = tool === 'web_search' ? searchRoute(model, applied?.webSearchRoute) : undefined
    if (route) usedModel = model.id
    routeKind = tool === 'web_fetch' ? 'page' : route ? 'native' : 'keyless'
    // Native providers generate an answer after retrieval, unlike keyless search and page fetches.
    const remaining =
      (route ? webLimits.nativeTimeoutMs : webLimits.pageOrKeylessTimeoutMs) -
      (Date.now() - startedAt)
    context.abortSignal?.throwIfAborted()
    if (remaining <= 0) throw new DOMException('Deadline exceeded', 'TimeoutError')
    using limit = deadline(remaining, context.abortSignal)
    const signal = limit.signal
    failureSignal = signal
    // Waiting inside serial would block the active requests' admission checks.
    releaseSlot = await reserveWeb(webState, tool === 'web_search' && !route, signal)
    requireWebEnabled(await settings(), tool, refusal())
    signal.throwIfAborted()
    const admit = async (attemptSignal?: AbortSignal) =>
      serial(async () => {
        signal.throwIfAborted()
        requireWebEnabled(await settings(), tool, refusal())
        attemptSignal?.throwIfAborted()
        if (attemptSignal) checkSearchAttemptRate(webState, Date.now())
        if (!admitted) {
          const root = String(ROOT_CONVERSATION_ID)
          const currentSettings = await settings()
          signal.throwIfAborted()
          attemptSignal?.throwIfAborted()
          requireWebEnabled(currentSettings, tool, refusal())
          if (tool === 'web_search' && containsUrl(normalized))
            throw new Error('query_contains_url')
          const now = Date.now()
          checkAdmissionRate(webState, tool, now)
          admitWeb(local, { root, tool, argument: normalized })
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
      const result = await fetchPage(normalized, maximum, signal, async () => {
        await admit()
      })
      const output = externalEnvelope(tool, normalized, result)
      grantUrls(local, String(ROOT_CONVERSATION_ID), 'page', result.links)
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
    grantUrls(local, String(ROOT_CONVERSATION_ID), 'search', [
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
    const hint = webFailureHint(failure)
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
