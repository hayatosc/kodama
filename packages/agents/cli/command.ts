/**
 * The local agent CLI's parsed arguments as a command, and the request each command sends to the
 * local Worker. Parsing stays in `index.ts`, since workerd has no `parseArgs`.
 *
 * @see docs/agents.md — Local agent CLI
 *
 * @module
 */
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
  ExtensionIdSchema,
  NotificationQuerySchema,
  NotificationReadSchema,
} from '../src/validation.ts'

/** Where the local Worker listens. */
export const LOCAL_WORKER_URL = 'http://127.0.0.1:5173'

/** The help text. */
export const USAGE = `Usage:
  pnpm agent dev seed-credentials < /secure/path/provider-keys.json
  pnpm agent seed [--credential ID ...]
  pnpm agent list
  pnpm agent mcp login <server-id> [--callback-port PORT] [--issuer URL] [--scope SCOPES]
  pnpm agent mcp list
  pnpm agent mcp connect|status|auth-status <server-id>
  pnpm agent mcp add|update|discover|assign|unassign|bearer|client|initial-token|attach|disconnect < request.json
  pnpm agent create <slug> --credential ID [--credential ID ...] [--name NAME]
  pnpm agent tools <agent> [tool ...]   Replace enabled optional tools; omit names to disable all
  pnpm agent credentials add --provider openai [--key-from-env ENV_NAME]
  pnpm agent credentials login --provider openai
  pnpm agent credentials list
  pnpm agent credentials assign <credential-id> <agent>
  pnpm agent credentials unassign <credential-id> <agent>
  pnpm agent credentials revoke <credential-id>
  pnpm agent send <agent> "message" [--request-id ID] [--steer] [--events]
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
first agent, slug assistant. Register/login, then seed --credential ID before sending.
The same agent continues its conversation. --events prints JSON events.
Retry with the same request ID and content to avoid duplicate input.
Ctrl+C disconnects; use cancel to stop the agent's work.
Credentials add reads the key from stdin when --key-from-env is absent.
Never pass a key as an argument. Login prints the ChatGPT authorization URL
and accepts a pasted redirect URL without echoing it. Credentials stay in memory
until write-only registration; reads return metadata only. Seed/create select registered IDs
explicitly with --credential (repeat once per provider). Seed without IDs only verifies an
already initialized installation. Login does not seed or create agents.`

/** The lifecycle moves the CLI can ask for. */
export const LIFECYCLE_ACTIONS = ['pause', 'resume', 'archive', 'restore', 'delete'] as const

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
  | { action: 'seed'; credentialIds?: string[] }
  | { action: 'create'; request: CreateAgentRequest & { credentialIds?: string[] } }
  | { action: 'tools'; agentRef: string; tools: string[]; requestId: string }
  | { action: 'credentials/add'; provider: string; keyFromEnv?: string; requestId: string }
  | { action: 'credentials/login'; provider: 'openai'; requestId: string }
  | {
      action: 'credentials/assign' | 'credentials/unassign'
      credentialId: string
      agentRef: string
    }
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
  steer: { type: 'boolean' },
  events: { type: 'boolean' },
  before: { type: 'string' },
  limit: { type: 'string' },
  unread: { type: 'boolean' },
  name: { type: 'string' },
  credential: { type: 'string', multiple: true },
  provider: { type: 'string' },
  'key-from-env': { type: 'string' },
  'media-type': { type: 'string' },
  cursor: { type: 'string' },
} as const

/** What `parseArgs` returns for {@link CLI_OPTIONS}. */
export interface ParsedArgs {
  values: {
    help?: boolean
    'callback-port'?: string
    issuer?: string
    scope?: string
    'initial-token-id'?: string
    'request-id'?: string
    steer?: boolean
    events?: boolean
    before?: string
    limit?: string
    unread?: boolean
    name?: string
    credential?: string[]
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
  if (action === 'tools' && rawAgentRef)
    return {
      action,
      agentRef: parseAgentRef(rawAgentRef),
      tools: positionals.slice(2),
      requestId: values['request-id'] ?? newRequestId(),
    }
  if (action === 'create' && positionals.length === 2 && rawAgentRef)
    return {
      action,
      request: {
        requestId: values['request-id'] ?? newRequestId(),
        slug: rawAgentRef,
        displayName: values.name ?? rawAgentRef,
        ...(values.credential ? { credentialIds: values.credential.map(parseAgentId) } : {}),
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
      const provider = values.provider
      if (!provider || !['openai', 'anthropic', 'google', 'xai', 'deepseek'].includes(provider))
        throw new Error('Choose a supported provider with --provider')
      const requestId = parseRequestId(values['request-id'] ?? newRequestId())
      if (rawAgentRef === 'login') {
        if (provider !== 'openai') throw new Error('ChatGPT login requires --provider openai')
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
    if ((rawAgentRef === 'assign' || rawAgentRef === 'unassign') && positionals.length === 4)
      return {
        action: `credentials/${rawAgentRef}`,
        credentialId: parseAgentId(content),
        agentRef: parseAgentRef(positionals[3]),
      }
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
  if (action === 'seed')
    return {
      action,
      ...(values.credential ? { credentialIds: values.credential.map(parseAgentId) } : {}),
    }
  const agentRef = parseAgentRef(rawAgentRef)
  if (action !== 'send') return { action, agentRef }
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
    const input: unknown = command.stdin ? JSON.parse(credentialJson ?? '') : {}
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new Error('MCP input must be an object')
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
      ? `${command.action}/${command.credentialId}${'agentRef' in command ? `/${command.agentRef}` : ''}`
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
                    : command.action === 'seed' && command.credentialIds
                      ? JSON.stringify({ credentialIds: command.credentialIds })
                      : command.action === 'tools'
                        ? JSON.stringify({ tools: command.tools, requestId: command.requestId })
                        : credentialJson,
      redirect: 'error',
    },
  }
}
