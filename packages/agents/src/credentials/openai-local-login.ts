/**
 * Local loopback login for OpenAI's ChatGPT subscription. Keeps the callback and
 * token-response checks in the app rather than patching pi-ai's OAuth module.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AuthInteraction, OAuthCredential } from '@earendil-works/pi-ai'

const AUTHORIZE_URL = 'https://auth.openai.com/api/accounts/authorize'
const TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token'
const RESOURCE = 'https://api.openai.com/v1'
const CALLBACK_HOST = '127.0.0.1'
const CALLBACK_PORT = 1455
const CALLBACK_PATH = '/auth/callback'
const REDIRECT_URI = `http://${CALLBACK_HOST}:${CALLBACK_PORT}${CALLBACK_PATH}`
const CLIENT_ID = 'dynamic_agent_client'
const DIRECT_SCOPE = 'chatgpt.tokens.use.direct'
const SCOPE = `openid profile email offline_access resource.invoke ${DIRECT_SCOPE}`
const EXPIRY_MARGIN_MS = 3 * 60 * 1000
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface OpenAILocalLoginOptions {
  agentName?: string
  getDeviceId?: () => string | undefined
}

type CallbackFailure =
  | 'invalid_parameters'
  | 'missing_state'
  | 'state_mismatch'
  | 'missing_code'
  | 'missing_client_id'

type AuthorizationResult =
  | { kind: 'failure'; failure: CallbackFailure }
  | { kind: 'denied'; error: string }
  | { kind: 'code'; code: string; clientId: string }

function callbackFailureMessage(failure: CallbackFailure) {
  switch (failure) {
    case 'invalid_parameters':
      return 'Invalid OAuth callback parameters'
    case 'missing_state':
      return 'Missing OAuth state'
    case 'state_mismatch':
      return 'OAuth state mismatch'
    case 'missing_code':
      return 'Missing authorization code'
    case 'missing_client_id':
      return 'OpenAI OAuth registration callback did not contain an issued client ID'
  }
}

function randomValue() {
  return randomBytes(32).toString('base64url')
}

async function generatePKCE() {
  const verifier = randomValue()
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function errorPage(message: string, detail?: string) {
  return `<!doctype html><html><body><h1>ChatGPT was not connected.</h1><p>${escapeHtml(message)}</p>${detail === undefined ? '' : `<p>${escapeHtml(detail)}</p>`}</body></html>`
}

function successPage() {
  return '<!doctype html><html><body><h1>ChatGPT authentication completed.</h1><p>You can close this window.</p></body></html>'
}

function authorizationResultFromCallback(url: URL, expectedState: string): AuthorizationResult {
  const params = url.searchParams
  if (
    ['state', 'code', 'client_id', 'error'].some((name) => params.getAll(name).length > 1) ||
    (params.has('error') && (params.has('code') || !params.get('error')))
  ) {
    return { kind: 'failure', failure: 'invalid_parameters' }
  }
  const state = params.get('state')
  if (!state) return { kind: 'failure', failure: 'missing_state' }
  if (state !== expectedState) return { kind: 'failure', failure: 'state_mismatch' }
  const error = params.get('error')
  if (error) return { kind: 'denied', error }
  const code = params.get('code')
  if (!code) return { kind: 'failure', failure: 'missing_code' }
  const clientId = params.get('client_id')?.trim()
  if (!clientId) return { kind: 'failure', failure: 'missing_client_id' }
  return { kind: 'code', code, clientId }
}

function authorizationResultFromManualInput(
  input: string,
  expectedState: string,
): { code: string; clientId: string } {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    throw new Error('Paste the full callback URL from the browser')
  }
  const expected = new URL(REDIRECT_URI)
  if (url.origin !== expected.origin || url.pathname !== expected.pathname) {
    throw new Error(`The pasted callback URL must start with ${REDIRECT_URI}`)
  }
  const result = authorizationResultFromCallback(url, expectedState)
  if (result.kind === 'failure') throw new Error(callbackFailureMessage(result.failure))
  if (result.kind === 'denied') throw new Error(`ChatGPT authorization failed: ${result.error}`)
  return { code: result.code, clientId: result.clientId }
}

function sendHtml(response: ServerResponse, status: number, body: string, after?: () => void) {
  response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' })
  response.end(body, after)
}

function startCallbackServer(expectedState: string) {
  return new Promise<{ server: Server; result: Promise<{ code: string; clientId: string }> }>(
    (resolve, reject) => {
      let resolveResult: ((result: { code: string; clientId: string }) => void) | undefined
      let rejectResult: ((error: Error) => void) | undefined
      const result = new Promise<{ code: string; clientId: string }>(
        (resolveAuthorization, rejectAuthorization) => {
          resolveResult = resolveAuthorization
          rejectResult = rejectAuthorization
        },
      )
      const server = createServer((request, response) => {
        try {
          const url = new URL(request.url || '', REDIRECT_URI)
          if (url.pathname !== CALLBACK_PATH) {
            sendHtml(response, 404, errorPage('Callback route not found.'))
            return
          }
          const authorizationResult = authorizationResultFromCallback(url, expectedState)
          if (authorizationResult.kind === 'failure') {
            sendHtml(response, 400, errorPage(callbackFailureMessage(authorizationResult.failure)))
            return
          }
          if (authorizationResult.kind === 'denied') {
            const error = `ChatGPT authorization failed: ${authorizationResult.error}`
            sendHtml(response, 400, errorPage('ChatGPT was not connected.'), () => {
              rejectResult?.(new Error(error))
            })
            return
          }
          const { code, clientId } = authorizationResult
          sendHtml(response, 200, successPage(), () => resolveResult?.({ code, clientId }))
        } catch {
          sendHtml(response, 500, errorPage('Internal error while processing the callback.'))
        }
      })
      server.once('error', reject)
      server.listen(CALLBACK_PORT, CALLBACK_HOST, () => {
        server.off('error', reject)
        server.on('error', (error) => rejectResult?.(error))
        resolve({ server, result })
      })
    },
  )
}

function requireTokenString(value: unknown, field: string) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`OpenAI OAuth token response has invalid ${field}`)
  }
  return value
}

async function requestToken(body: URLSearchParams, signal: AbortSignal) {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    redirect: 'error',
    headers: {
      accept: 'application/json',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body,
    signal,
  })
  if (!response.ok) {
    const responseBody = await response.text().catch(() => '')
    throw new Error(
      `OpenAI OAuth token request failed (${response.status}): ${responseBody || response.statusText}`,
    )
  }
  if (response.status !== 200) {
    await response.body?.cancel()
    throw new Error('OpenAI OAuth token response requires HTTP 200')
  }
  const data: unknown = await response.json()
  if (!isRecord(data)) throw new Error('OpenAI OAuth token response must be an object')
  return data
}

function validEndpointIdToken(token: unknown, clientId: string, nonce: string) {
  if (typeof token !== 'string') return false
  const parts = token.split('.')
  if (
    parts.length !== 3 ||
    parts.some((part) => part.length % 4 === 1 || !/^[A-Za-z0-9_-]+$/.test(part))
  )
    return false
  const [headerPart, payloadPart] = parts
  if (headerPart === undefined || payloadPart === undefined) return false
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
    const decode = (part: string): unknown =>
      JSON.parse(utf8.decode(Buffer.from(part, 'base64url')))
    const header = decode(headerPart)
    const claims = decode(payloadPart)
    if (!isRecord(header) || !isRecord(claims)) return false
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
    return (
      header.alg === 'RS256' &&
      claims.iss === 'https://auth.openai.com' &&
      typeof claims.sub === 'string' &&
      claims.sub.length > 0 &&
      audience.length === 1 &&
      audience[0] === clientId &&
      (claims.azp === undefined || claims.azp === clientId) &&
      typeof claims.iat === 'number' &&
      Number.isFinite(claims.iat) &&
      typeof claims.exp === 'number' &&
      Number.isFinite(claims.exp) &&
      claims.exp > Date.now() / 1000 &&
      claims.nonce === nonce
    )
  } catch {
    return false
  }
}

function credentialFromTokenResponse(
  token: Record<string, unknown>,
  clientId: string,
): OAuthCredential {
  const access = requireTokenString(token.access_token, 'access_token')
  const refresh = requireTokenString(token.refresh_token, 'refresh_token')
  const scope = requireTokenString(token.scope, 'scope')
  const expiresIn = token.expires_in
  if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new Error('OpenAI OAuth token response has invalid expires_in')
  }
  const scopes = scope.trim().split(/\s+/).filter(Boolean)
  if (!scopes.includes(DIRECT_SCOPE)) {
    throw new Error(`OpenAI OAuth grant did not include ${DIRECT_SCOPE}`)
  }
  return {
    type: 'oauth',
    access,
    refresh,
    expires: Date.now() + expiresIn * 1000 - EXPIRY_MARGIN_MS,
    clientId,
    scopes,
  }
}

async function exchangeAuthorizationCode(
  code: string,
  verifier: string,
  clientId: string,
  nonce: string,
  signal: AbortSignal,
) {
  const token = await requestToken(
    new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
      resource: RESOURCE,
    }),
    signal,
  )
  if (typeof token.token_type !== 'string' || token.token_type.toLowerCase() !== 'bearer') {
    throw new Error('OpenAI OAuth token response did not contain a Bearer token type')
  }
  if (!validEndpointIdToken(token.id_token, clientId, nonce)) {
    throw new Error('OpenAI OAuth token response has invalid id_token')
  }
  return credentialFromTokenResponse(token, clientId)
}

function agentHostId(deviceId: string | undefined) {
  if (!deviceId || !UUID_PATTERN.test(deviceId)) {
    throw new Error('Sign in with ChatGPT requires a device ID (UUID) for this installation')
  }
  return `urn:uuid:${deviceId.toLowerCase()}`
}

function errorCode(error: unknown) {
  return isRecord(error) && typeof error.code === 'string' ? error.code : undefined
}

export async function loginOpenAIChatGPT(
  interaction: AuthInteraction & { signal: AbortSignal },
  options?: OpenAILocalLoginOptions,
): Promise<OAuthCredential> {
  const hostId = agentHostId(options?.getDeviceId?.())
  const { verifier, challenge } = await generatePKCE()
  const state = randomValue()
  const nonce = randomValue()
  const callback = await startCallbackServer(state).catch((error: unknown) => {
    if (errorCode(error) !== 'EADDRINUSE') throw error
    throw new Error(
      `Port ${CALLBACK_PORT} is in use, probably by an unfinished login in another pi session or by the Codex CLI. Cancel that login and try again.`,
    )
  })
  const authorizationUrl = new URL(AUTHORIZE_URL)
  authorizationUrl.search = new URLSearchParams({
    client_id: CLIENT_ID,
    agent_name_hint: options?.agentName ?? 'Pi',
    ext_agent_host_id: hostId,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    resource: RESOURCE,
    scope: SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    nonce,
  }).toString()
  interaction.notify({
    type: 'auth_url',
    url: authorizationUrl.toString(),
    instructions:
      'Complete sign-in in your browser. If the callback does not complete, paste the final redirect URL here.',
  })
  const manualAbort = new AbortController()
  const manualCode = interaction
    .prompt({
      type: 'manual_code',
      message: 'Complete login in your browser, or paste the final redirect URL here:',
      placeholder: REDIRECT_URI,
      signal: AbortSignal.any([manualAbort.signal, interaction.signal]),
    })
    .then((input) => authorizationResultFromManualInput(input, state))
  try {
    const result = await Promise.race([callback.result, manualCode])
    interaction.notify({ type: 'progress', message: 'Exchanging authorization code for tokens...' })
    return await exchangeAuthorizationCode(
      result.code,
      verifier,
      result.clientId,
      nonce,
      interaction.signal,
    )
  } catch (error) {
    if (interaction.signal.aborted) throw new Error('Login cancelled')
    throw error
  } finally {
    manualAbort.abort()
    await new Promise<void>((resolve) => setTimeout(resolve, 25))
    callback.server.close()
    callback.server.closeAllConnections()
  }
}
