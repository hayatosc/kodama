/**
 * Server-only OAuth boundary helpers for the UI Worker: same-origin/CSRF enforcement, browser-binding
 * cookies, public metadata exemption, and strict callback verification.
 *
 * @module
 */

import { error, type Cookies } from '@sveltejs/kit'
import * as v from 'valibot'
import {
  McpOAuthCompleteSchema,
  type McpCallbackOutcome,
  type McpSyncOutcome,
} from '#shared/lib/mcp.js'
import { AccessError, authenticate } from '#shared/server/access.js'

const COOKIE_HTTPS = '__Host-kodama_mcp_oauth'
const COOKIE_DEV_HTTP = 'kodama_mcp_oauth'
const NONCE_PATTERN = /^[A-Za-z0-9_-]{32,256}$/u
const COOKIE_MAX_AGE_SECONDS = 600

export const MCP_CALLBACK_HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
} as const

/** Allow unauthenticated reads only on the public OAuth Client ID Metadata Document route. */
export function isPublicMcpMetadataRequest(request: Request, url: URL): boolean {
  return (
    (request.method === 'GET' || request.method === 'HEAD') &&
    url.pathname === '/oauth/mcp-client.json'
  )
}

/** Enforce Cloudflare Access for every route except the public MCP client metadata document. */
export async function authenticateHookRequest(
  event: { request: Request; url: URL; locals: Partial<App.Locals> },
  resolve: () => Promise<Response> | Response,
  settings: { teamDomain: string; audience: string } | undefined,
  options: { dev: boolean },
): Promise<Response> {
  if (isPublicMcpMetadataRequest(event.request, event.url)) {
    return resolve()
  }
  try {
    event.locals.operator = await authenticate(event.request, settings, options)
  } catch (failure) {
    if (failure instanceof AccessError) return new Response(failure.message, { status: 403 })
    throw failure
  }
  return resolve()
}

/** Reject cross-site or missing-Origin requests before mutating OAuth or MCP state. */
export function requireSameOrigin(request: Request, url: URL): void {
  const fetchSite = request.headers.get('sec-fetch-site')
  if (fetchSite && fetchSite !== 'same-origin') {
    error(403, 'Cross-origin request refused')
  }
  const originHeader = request.headers.get('origin')
  if (!originHeader || originHeader === 'null') {
    error(403, 'Cross-origin request refused')
  }
  let parsedOrigin: URL
  try {
    parsedOrigin = new URL(originHeader)
  } catch {
    error(403, 'Cross-origin request refused')
  }
  if (parsedOrigin.origin === 'null' || parsedOrigin.origin !== url.origin) {
    error(403, 'Cross-origin request refused')
  }
}

function cookieDescriptor(url: URL, isDev: boolean): { name: string; secure: boolean } | undefined {
  if (url.protocol === 'https:') return { name: COOKIE_HTTPS, secure: true }
  if (isDev && url.protocol === 'http:') return { name: COOKIE_DEV_HTTP, secure: false }
  return undefined
}

function randomNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '')
}

/** Read or mint the HttpOnly, SameSite=Lax browser-binding cookie for MCP OAuth initiation. */
export function ensureMcpBrowserNonce(cookies: Cookies, url: URL, isDev: boolean): string {
  const descriptor = cookieDescriptor(url, isDev)
  if (!descriptor) error(400, 'HTTPS is required for MCP OAuth')
  const existing = cookies.get(descriptor.name)
  const nonce = existing && NONCE_PATTERN.test(existing) ? existing : randomNonce()
  cookies.set(descriptor.name, nonce, {
    path: '/',
    httpOnly: true,
    secure: descriptor.secure,
    sameSite: 'lax',
    maxAge: COOKIE_MAX_AGE_SECONDS,
  })
  return nonce
}

/** Read the existing HttpOnly browser-binding cookie if present and well-formed. */
export function readMcpBrowserNonce(
  cookies: Cookies,
  url: URL,
  isDev: boolean,
): string | undefined {
  const descriptor = cookieDescriptor(url, isDev)
  if (!descriptor) return undefined
  const value = cookies.get(descriptor.name)
  return value && NONCE_PATTERN.test(value) ? value : undefined
}

const CALLBACK_ERROR_OUTCOME: Record<string, McpCallbackOutcome> = {
  mcp_auth_callback_invalid: 'invalid_callback',
  mcp_auth_binding_changed: 'binding_changed',
  mcp_auth_callback_consumed: 'consumed',
  mcp_scope_changed: 'scope_changed',
  mcp_reauth_required: 'reauth_required',
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

function failureDetails(failure: unknown): {
  outcome: McpCallbackOutcome
  transactionId?: string
} {
  if (!(failure instanceof Error)) return { outcome: 'failed' }
  const match = /^(mcp_[a-z_]+)(?::([^:]+))?$/.exec(failure.message.trim())
  const code = match?.[1]
  const tx = match?.[2]
  return {
    outcome: (code ? CALLBACK_ERROR_OUTCOME[code] : undefined) ?? 'failed',
    ...(tx && UUID_PATTERN.test(tx) ? { transactionId: tx } : {}),
  }
}

/**
 * Validate an incoming AS callback, claim and complete it once through `AgentService.mcpAuth`,
 * optionally sync tools for non-chat completions using the transaction's verified `serverId`, and
 * return a safe closed-set result location without ever logging codes, states, or errors.
 */
export async function handleMcpOAuthCallback(options: {
  url: URL
  browserNonce: string | undefined
  complete: (input: unknown) => Promise<unknown>
  sync?: (input: { serverId: string; credentialId: string }) => Promise<McpSyncOutcome>
}): Promise<{
  search: string
  location: string
  headers: typeof MCP_CALLBACK_HEADERS
}> {
  const resultOf = (
    outcome: McpCallbackOutcome,
    extra?: {
      transactionId?: string
      discovery?: 'discovered' | 'pending' | 'failed'
      sync?: McpSyncOutcome
    },
  ) => {
    const params = new URLSearchParams({ outcome })
    if (extra?.transactionId) params.set('tx', extra.transactionId)
    if (extra?.discovery) params.set('discovery', extra.discovery)
    if (extra?.sync) params.set('sync', extra.sync)
    const search = `?${params.toString()}`
    return {
      search,
      location: `/auth/mcp/result${search}`,
      headers: MCP_CALLBACK_HEADERS,
    }
  }

  const { url, browserNonce, complete, sync } = options
  if (!browserNonce || !NONCE_PATTERN.test(browserNonce)) {
    return resultOf('invalid_callback')
  }
  if (['state', 'code', 'error', 'iss'].some((key) => url.searchParams.getAll(key).length > 1)) {
    return resultOf('invalid_callback')
  }
  const state = url.searchParams.get('state') ?? ''
  if (state.length < 32 || state.length > 256) {
    return resultOf('invalid_callback')
  }
  const oauthError = url.searchParams.get('error')
  const code = url.searchParams.get('code')
  const denied = oauthError !== null
  if (
    oauthError === '' ||
    (denied && code !== null) ||
    (!denied && (!code || code.length > 8_192))
  ) {
    return resultOf('invalid_callback')
  }
  const hasIss = url.searchParams.has('iss')
  const iss = url.searchParams.get('iss') ?? ''

  try {
    const raw = await complete({
      operation: 'complete',
      state,
      browserNonce,
      ...(denied ? { denied: true } : { code: code ?? '' }),
      ...(hasIss ? { issuer: iss } : {}),
    })
    const completed = v.parse(McpOAuthCompleteSchema, raw)
    if (completed.status === 'denied') {
      return resultOf(
        'denied',
        completed.transactionId ? { transactionId: completed.transactionId } : undefined,
      )
    }
    if (completed.requestId !== null) {
      return resultOf('completed', {
        ...(completed.transactionId ? { transactionId: completed.transactionId } : {}),
        ...(completed.discovery ? { discovery: completed.discovery } : {}),
      })
    }
    let syncOutcome: McpSyncOutcome | undefined
    if (sync) {
      if (!completed.serverId) {
        syncOutcome = 'failed'
      } else {
        try {
          syncOutcome = await sync({
            serverId: completed.serverId,
            credentialId: completed.credentialId,
          })
        } catch {
          syncOutcome = 'failed'
        }
      }
    }
    return resultOf('completed', {
      ...(completed.transactionId ? { transactionId: completed.transactionId } : {}),
      ...(syncOutcome ? { sync: syncOutcome } : {}),
    })
  } catch (failure) {
    const details = failureDetails(failure)
    return resultOf(
      details.outcome,
      details.transactionId ? { transactionId: details.transactionId } : undefined,
    )
  }
}
