import type { KeylessAttempt, KeylessProvider, ProviderState } from './providers/keyless.ts'

export const webLimits = {
  concurrency: 2,
  keylessConcurrency: 1,
  maxQueued: 16,
  searchesPerMinute: 10,
  fetchesPerMinute: 30,
  nativeTimeoutMs: 60_000,
  pageOrKeylessTimeoutMs: 15_000,
} as const

export interface WebState {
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

export function checkSearchAttemptRate(state: WebState, now: number): void {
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
