/**
 * The local agent CLI's parsed arguments as a command, and the request each command sends to the
 * local Worker. Parsing stays in `index.ts`, since workerd has no `parseArgs`.
 *
 * @see docs/agents.md — Local agent CLI
 *
 * @module
 */
import { isOAuthProvider } from '../src/credentials/provider-catalog.ts'
import { uuidv7 } from '../src/lib/uuid.ts'
import type {
  CreateAgentRequest,
  NotificationQuery,
  NotificationRead,
  SendMessageRequest,
} from '../src/protocol.ts'
import {
  parseAgentId,
  parseAgentRef,
  parseInput,
  parseMessage,
  parseRequestId,
  ProviderIdSchema,
  ExtensionIdSchema,
  NotificationQuerySchema,
  NotificationReadSchema,
} from '../src/validation.ts'

/** Where the local Worker listens. */
export const LOCAL_WORKER_URL = 'http://127.0.0.1:5173'

/** The help text. */
export const USAGE = `Usage:
  pnpm agent dev seed-credentials < /secure/path/provider-keys.json
  pnpm agent seed
  pnpm agent list
  pnpm agent mcp login <server-id> [--callback-port PORT] [--issuer URL] [--scope SCOPES]
                       [--request-id ID] [--initial-token-id ID]
  pnpm agent mcp list
  pnpm agent mcp connect|status|auth-status <server-id>
  pnpm agent mcp add|update|discover|assign|unassign|bearer|client|client-loopback|initial-token|attach|disconnect < request.json
  pnpm agent create <slug> [--name NAME]
  pnpm agent tools <agent> [tool ...]
  pnpm agent tools <agent-uuid> [tool ...] --request-id ID --expected-version N
  pnpm agent credentials add --provider PROVIDER_ID [--key-from-env ENV_NAME]
  pnpm agent credentials login --provider PROVIDER_ID
  pnpm agent credentials list
  pnpm agent credentials revoke <credential-id>
  pnpm agent send <agent> "message" [--steer] [--events]
  pnpm agent send <agent-uuid> "message" --request-id ID [--steer] [--events]
  pnpm agent attention <agent>
  pnpm agent snapshot <agent>
  pnpm agent notifications <agent> [--before SEQ] [--limit N] [--unread]
  pnpm agent notification-read <agent> <seq>
  pnpm agent cancel <agent>
  pnpm agent pause|resume|archive|restore|delete <agent>
  pnpm agent consistency [check]   Show the latest consistency report, or run a check now
  pnpm agent artifacts upload <agent> <path> [--media-type TYPE]
  pnpm agent artifacts list <agent> [--cursor ID] [--limit N]
  pnpm agent artifacts download <agent> <artifact-id> <new-path>
  pnpm agent artifacts delete <agent> <artifact-id>

Start pnpm dev:agents in another terminal first (localhost:5173).
<agent> is a UUID, a slug, or a unique UUID prefix; the seed creates the
first agent, slug assistant. Register a key or log in, then seed before sending.
The same agent continues its conversation. --events prints JSON events.
For a retryable send, use the full agentId from list and --request-id from the first
attempt. Repeat the command unchanged; a slug may later name a different agent.
Tools replaces the optional tool list; omit names to disable all. For retryable edits,
use the full agentId and both flags from the first attempt (N is desiredVersion from list).
Repeat the command unchanged.
Ctrl+C disconnects; use cancel to stop the agent's work.
Credentials add reads the key from stdin when --key-from-env is absent.
Never pass a key as an argument. Login prints the ChatGPT authorization URL
and accepts a pasted redirect URL without echoing it. Credentials stay in memory
until write-only registration; reads return metadata only. Each provider has one
credential: adding a key or logging in replaces the provider's previous one, and every
agent on that provider uses it. Login does not seed or create agents.`

/** The lifecycle moves the CLI can ask for. */
const LIFECYCLE_ACTIONS = ['pause', 'resume', 'archive', 'restore', 'delete'] as const

/** One of {@link LIFECYCLE_ACTIONS}. */
export type LifecycleAction = (typeof LIFECYCLE_ACTIONS)[number]

function isLifecycleAction(action: string | undefined): action is LifecycleAction {
  return LIFECYCLE_ACTIONS.some((candidate) => candidate === action)
}

/** One CLI invocation. */
export type Command =
  | { action: 'help' }
  | {
      action: 'mcp'
      operation: string
      serverId?: string
      stdin: boolean
      callbackPort?: number
      issuer?: string
      scope?: string
      requestId?: string
      initialTokenId?: string
    }
  | { action: 'artifact-upload'; agentRef: string; path: string; mediaType: string }
  | { action: 'artifact-list'; agentRef: string; cursor?: string; limit?: number }
  | { action: 'artifact-download'; agentRef: string; artifactId: string; path: string }
  | { action: 'artifact-delete'; agentRef: string; artifactId: string }
  | { action: 'list' | 'credentials/list' | 'credentials/installation' }
  | { action: 'consistency' | 'consistency/check' }
  | { action: 'seed' }
  | { action: 'create'; request: CreateAgentRequest }
  | {
      action: 'tools'
      agentRef: string
      tools: string[]
      requestId: string
      expectedVersion?: number
    }
  | { action: 'credentials/add'; provider: string; keyFromEnv?: string; requestId: string }
  | { action: 'credentials/login'; provider: string; requestId: string }
  | { action: 'credentials/revoke'; credentialId: string }
  | { action: 'dev/seed-credentials' }
  | { action: 'snapshot' | 'cancel' | 'attention'; agentRef: string }
  | { action: LifecycleAction; agentRef: string }
  | { action: 'notifications'; agentRef: string; query: NotificationQuery }
  | { action: 'notification-read'; agentRef: string; request: NotificationRead }
  | { action: 'send'; agentRef: string; message: SendMessageRequest; events: boolean }

/** The CLI's options, for `parseArgs` from `node:util`. */
export const CLI_OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  'callback-port': { type: 'string' },
  issuer: { type: 'string' },
  scope: { type: 'string' },
  'initial-token-id': { type: 'string' },
  'request-id': { type: 'string' },
  'expected-version': { type: 'string' },
  steer: { type: 'boolean' },
  events: { type: 'boolean' },
  before: { type: 'string' },
  limit: { type: 'string' },
  unread: { type: 'boolean' },
  name: { type: 'string' },
  provider: { type: 'string' },
  'key-from-env': { type: 'string' },
  'media-type': { type: 'string' },
  cursor: { type: 'string' },
} as const

/** What `parseArgs` returns for {@link CLI_OPTIONS}. */
interface ParsedArgs {
  values: {
    help?: boolean
    'callback-port'?: string
    issuer?: string
    scope?: string
    'initial-token-id'?: string
    'request-id'?: string
    'expected-version'?: string
    steer?: boolean
    events?: boolean
    before?: string
    limit?: string
    unread?: boolean
    name?: string
    provider?: string
    'key-from-env'?: string
    'media-type'?: string
    cursor?: string
  }
  positionals: string[]
}

/**
 * The command of the parsed arguments.
 *
 * @param newRequestId - Supplies the request ID when `--request-id` is absent.
 * @throws {@link Error} When the action or the number of arguments is wrong.
 * @throws {@link TypeError} When the agent reference or the message is invalid.
 */
export function toCommand(
  { values, positionals }: ParsedArgs,
  newRequestId: () => string = uuidv7,
): Command {
  if (values.help || positionals.length === 0) return { action: 'help' }
  if (positionals[0] === 'mcp') {
    const operation = positionals[1]
    if (operation === 'login' && positionals.length === 3) {
      const callbackPort =
        values['callback-port'] === undefined ? 0 : Number(values['callback-port'])
      if (
        !Number.isInteger(callbackPort) ||
        callbackPort < 0 ||
        callbackPort > 65_535 ||
        (callbackPort > 0 && callbackPort < 1024)
      )
        throw new Error('Callback port must be 0 or between 1024 and 65535')
      return {
        action: 'mcp',
        operation,
        serverId: parseAgentId(positionals[2]),
        stdin: false,
        callbackPort,
        issuer: values.issuer,
        scope: values.scope,
        requestId: values['request-id'],
        initialTokenId: values['initial-token-id'],
      }
    }
    if (operation === 'list' && positionals.length === 2)
      return { action: 'mcp', operation, stdin: false }
    if (
      operation &&
      ['connect', 'status', 'auth-status'].includes(operation) &&
      positionals.length === 3
    )
      return { action: 'mcp', operation, serverId: parseAgentId(positionals[2]), stdin: false }
    if (
      operation &&
      [
        'add',
        'update',
        'discover',
        'assign',
        'unassign',
        'bearer',
        'client',
        'client-loopback',
        'initial-token',
        'attach',
        'disconnect',
      ].includes(operation) &&
      positionals.length === 2
    )
      return { action: 'mcp', operation, stdin: true }
    throw new Error(
      'Invalid MCP command; supply structured input on stdin, never secrets as arguments',
    )
  }
  if (positionals[0] === 'attention' && positionals.length === 2)
    return { action: 'attention', agentRef: parseAgentRef(positionals[1]) }
  const [action, rawAgentRef, content] = positionals
  if (action === 'dev' && rawAgentRef === 'seed-credentials' && positionals.length === 2)
    return { action: 'dev/seed-credentials' }
  if (action === 'list' && positionals.length === 1) return { action }
  if (action === 'consistency' && positionals.length === 1) return { action }
  if (action === 'consistency' && rawAgentRef === 'check' && positionals.length === 2)
    return { action: 'consistency/check' }
  if (action === 'tools' && rawAgentRef) {
    const version = values['expected-version']
    if ((version === undefined) !== (values['request-id'] === undefined))
      throw new Error('Use --request-id and --expected-version together for tools edits')
    const expectedVersion = Number(version)
    if (
      version !== undefined &&
      (!/^[1-9][0-9]*$/u.test(version) || !Number.isSafeInteger(expectedVersion))
    )
      throw new Error('--expected-version must be a positive safe integer')
    return {
      action,
      agentRef: version === undefined ? parseAgentRef(rawAgentRef) : parseAgentId(rawAgentRef),
      tools: positionals.slice(2),
      requestId: parseRequestId(values['request-id'] ?? newRequestId()),
      ...(version === undefined ? {} : { expectedVersion }),
    }
  }
  if (action === 'create' && positionals.length === 2 && rawAgentRef)
    return {
      action,
      request: {
        requestId: values['request-id'] ?? newRequestId(),
        slug: rawAgentRef,
        displayName: values.name ?? rawAgentRef,
      },
    }
  if (action === 'artifacts') {
    const agentRef = parseAgentRef(content)
    const argument = positionals[3]
    if (rawAgentRef === 'upload' && positionals.length === 4 && argument)
      return {
        action: 'artifact-upload',
        agentRef,
        path: argument,
        mediaType: values['media-type'] ?? 'application/octet-stream',
      }
    if (rawAgentRef === 'list' && positionals.length === 3) {
      const limit = values.limit === undefined ? undefined : Number(values.limit)
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100))
        throw new Error('Artifact limit must be 1–100')
      return {
        action: 'artifact-list',
        agentRef,
        ...(values.cursor === undefined
          ? {}
          : { cursor: parseInput(ExtensionIdSchema, values.cursor) }),
        ...(limit === undefined ? {} : { limit }),
      }
    }
    if (rawAgentRef === 'download' && positionals.length === 5 && positionals[4])
      return {
        action: 'artifact-download',
        agentRef,
        artifactId: parseInput(ExtensionIdSchema, argument),
        path: positionals[4],
      }
    if (rawAgentRef === 'delete' && positionals.length === 4)
      return {
        action: 'artifact-delete',
        agentRef,
        artifactId: parseInput(ExtensionIdSchema, argument),
      }
    throw new Error('Invalid artifacts command; see pnpm agent --help')
  }
  if (action === 'credentials') {
    if (rawAgentRef === 'list' && positionals.length === 2) return { action: 'credentials/list' }
    if ((rawAgentRef === 'add' || rawAgentRef === 'login') && positionals.length === 2) {
      const provider = parseInput(ProviderIdSchema, values.provider)
      const requestId = parseRequestId(values['request-id'] ?? newRequestId())
      if (rawAgentRef === 'login') {
        if (provider === 'google-ai-ultra')
          throw new Error('Google AI Ultra uses your own OAuth client. Connect it in Settings.')
        if (!isOAuthProvider(provider)) throw new Error(`No subscription login for ${provider}`)
        return { action: 'credentials/login', provider, requestId }
      }
      return {
        action: 'credentials/add',
        provider,
        requestId,
        ...(values['key-from-env'] ? { keyFromEnv: values['key-from-env'] } : {}),
      }
    }
    if (rawAgentRef === 'revoke' && positionals.length === 3)
      return { action: 'credentials/revoke', credentialId: parseAgentId(content) }
    throw new Error('Invalid credential command; see pnpm agent --help')
  }
  if (action === 'notifications' && positionals.length === 2)
    return {
      action,
      agentRef: parseAgentRef(rawAgentRef),
      query: parseInput(NotificationQuerySchema, {
        ...(values.before === undefined ? {} : { before: Number(values.before) }),
        ...(values.limit === undefined ? {} : { limit: Number(values.limit) }),
        unreadOnly: values.unread === true,
      }),
    }
  if (action === 'notification-read' && positionals.length === 3)
    return {
      action,
      agentRef: parseAgentRef(rawAgentRef),
      request: parseInput(NotificationReadSchema, { seq: Number(content) }),
    }
  if (isLifecycleAction(action) && positionals.length === 2)
    return { action, agentRef: parseAgentRef(rawAgentRef) }
  if (action !== 'seed' && action !== 'send' && action !== 'snapshot' && action !== 'cancel') {
    throw new Error('Invalid command or arguments; see pnpm agent --help')
  }
  const expected = action === 'send' ? 3 : action === 'seed' ? 1 : 2
  if (positionals.length !== expected) {
    throw new Error('Unexpected arguments; quote the message and see pnpm agent --help')
  }
  if (action === 'seed') return { action }
  if (action !== 'send') return { action, agentRef: parseAgentRef(rawAgentRef) }
  const agentRef =
    values['request-id'] === undefined ? parseAgentRef(rawAgentRef) : parseAgentId(rawAgentRef)
  const message = parseMessage({
    requestId: values['request-id'] ?? newRequestId(),
    content,
    whenBusy: values.steer ? 'steer' : 'followUp',
  })
  return { action, agentRef, message, events: values.events === true }
}

/** The URL and request that run `command` on the local Worker's CLI adapter. */
export function commandRequest(
  command: Exclude<Command, { action: 'help' }>,
  token: string,
  credentialJson?: string,
  artifact?: { filename: string; bytes: Uint8Array },
): { url: string; init: RequestInit } {
  if (command.action === 'mcp') {
    let input: unknown
    try {
      input = command.stdin ? JSON.parse(credentialJson ?? '') : {}
    } catch {
      throw new Error('MCP input must be a JSON object')
    }
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new Error('MCP input must be a JSON object')
    return {
      url: `${LOCAL_WORKER_URL}/cli/mcp/${['client', 'client-loopback', 'initial-token', 'attach', 'auth-status'].includes(command.operation) ? 'auth' : 'manage'}`,
      init: {
        method: 'POST',
        redirect: 'error',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...input,
          operation: command.operation === 'auth-status' ? 'status' : command.operation,
          ...(command.serverId ? { serverId: command.serverId } : {}),
        }),
      },
    }
  }
  if (command.action === 'artifact-upload') {
    if (!artifact) throw new Error('Missing upload bytes')
    const form = new FormData()
    form.set('filename', artifact.filename)
    form.set('mediaType', command.mediaType)
    form.set('file', new Blob([new Uint8Array(artifact.bytes)]))
    return {
      url: `${LOCAL_WORKER_URL}/cli/artifact-upload/${command.agentRef}`,
      init: {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: form,
        redirect: 'error',
      },
    }
  }
  const path =
    'credentialId' in command
      ? `${command.action}/${command.credentialId}`
      : 'agentRef' in command
        ? `${command.action}/${command.agentRef}`
        : command.action === 'credentials/login'
          ? 'credentials/add'
          : command.action
  return {
    url: `${LOCAL_WORKER_URL}/cli/${path}`,
    init: {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body:
        command.action === 'artifact-download' || command.action === 'artifact-delete'
          ? JSON.stringify({ artifactId: command.artifactId })
          : command.action === 'artifact-list'
            ? JSON.stringify({
                ...(command.cursor ? { cursor: command.cursor } : {}),
                ...(command.limit === undefined ? {} : { limit: command.limit }),
              })
            : command.action === 'send'
              ? JSON.stringify(command.message)
              : command.action === 'notifications'
                ? JSON.stringify(command.query)
                : command.action === 'notification-read'
                  ? JSON.stringify(command.request)
                  : command.action === 'create'
                    ? JSON.stringify(command.request)
                    : command.action === 'tools'
                      ? JSON.stringify({
                          tools: command.tools,
                          requestId: command.requestId,
                          expectedVersion: command.expectedVersion,
                        })
                      : credentialJson,
      redirect: 'error',
    },
  }
}
