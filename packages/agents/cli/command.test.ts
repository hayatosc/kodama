import { describe, expect, it } from 'vite-plus/test'
import { commandRequest, LOCAL_WORKER_URL, toCommand } from './command.ts'

const agentId = '0190a8e2-5f1c-7a3b-8c4d-123456789abc'

function command(positionals: string[], values: Parameters<typeof toCommand>[0]['values'] = {}) {
  return toCommand({ positionals, values }, () => 'generated')
}

describe('toCommand', () => {
  it('parses native OAuth options and routes client configuration through authenticated RPC', () => {
    expect(
      command(['mcp', 'login', agentId], {
        'callback-port': '49152',
        issuer: 'https://as.example.com',
        scope: 'read',
      }),
    ).toMatchObject({
      action: 'mcp',
      operation: 'login',
      serverId: agentId,
      callbackPort: 49152,
      issuer: 'https://as.example.com',
      scope: 'read',
      stdin: false,
    })
    expect(command(['mcp', 'login', agentId])).toMatchObject({ callbackPort: 0 })
    for (const port of ['-1', '80', '65536', '1.5', 'oops'])
      expect(() => command(['mcp', 'login', agentId], { 'callback-port': port })).toThrow(
        'Callback port',
      )
    const client = command(['mcp', 'client-loopback'])
    if (client.action !== 'mcp') throw new Error('Expected MCP')
    expect(commandRequest(client, 'token', '{}').url).toBe(`${LOCAL_WORKER_URL}/cli/mcp/auth`)
  })
  it('routes MCP management and secret input without accepting secrets in argv', () => {
    expect(command(['mcp', 'list'])).toEqual({ action: 'mcp', operation: 'list', stdin: false })
    const request = (operation: string, text: string) => {
      const parsed = command(['mcp', operation])
      if (parsed.action !== 'mcp') throw new Error('Expected MCP command')
      return commandRequest(parsed, 'fixture-dev-token', text)
    }
    const bearer = request('bearer', JSON.stringify({ serverId: agentId, secret: 'stdin-only' }))
    expect(bearer.url).toContain('/cli/mcp/manage')
    const client = request('client', JSON.stringify({ serverId: agentId }))
    expect(client.url).toContain('/cli/mcp/auth')
    expect(() => command(['mcp', 'bearer', 'argv-secret'])).toThrow()
    expect(() => request('assign', '[]')).toThrow('MCP input must be a JSON object')
  })
  it('parses artifact commands and sends bytes as multipart rather than JSON strings', async () => {
    const upload = command(['artifacts', 'upload', '019a303e', '/tmp/image.png'], {
      'media-type': 'image/png',
    })
    expect(upload).toEqual({
      action: 'artifact-upload',
      agentRef: '019a303e',
      path: '/tmp/image.png',
      mediaType: 'image/png',
    })
    if (upload.action !== 'artifact-upload') throw new Error('Expected upload')
    const request = commandRequest(upload, 'token', undefined, {
      filename: 'image.png',
      bytes: new Uint8Array([0, 255, 128]),
    })
    expect(request.url).toBe(`${LOCAL_WORKER_URL}/cli/artifact-upload/019a303e`)
    const form = request.init.body
    if (!(form instanceof FormData)) throw new Error('Expected multipart body')
    const file = form.get('file')
    if (!file || typeof file === 'string') throw new Error('Expected binary form file')
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([0, 255, 128]))
    expect(command(['artifacts', 'list', '019a303e'], { cursor: 'id', limit: '2' })).toEqual({
      action: 'artifact-list',
      agentRef: '019a303e',
      cursor: 'id',
      limit: 2,
    })
    expect(command(['artifacts', 'download', '019a303e', 'id', 'new.zip'])).toEqual({
      action: 'artifact-download',
      agentRef: '019a303e',
      artifactId: 'id',
      path: 'new.zip',
    })
    expect(command(['artifacts', 'delete', '019a303e', 'id'])).toEqual({
      action: 'artifact-delete',
      agentRef: '019a303e',
      artifactId: 'id',
    })
    expect(() => command(['artifacts', 'list', '019a303e'], { limit: '101' })).toThrow()
    expect(() => command(['artifacts', 'download', '019a303e', '../key', 'x'])).toThrow()
    expect(() => command(['artifacts', 'download', '019a303e', 'id'])).toThrow()
  })
  it('omits an absent artifact cursor but rejects an explicitly empty one', () => {
    expect(command(['artifacts', 'list', '019a303e'])).toEqual({
      action: 'artifact-list',
      agentRef: '019a303e',
    })
    expect(() => command(['artifacts', 'list', '019a303e'], { cursor: '' })).toThrow(TypeError)
  })

  it('sets the full optional tool selection, including an empty selection', () => {
    expect(command(['tools', '019a303e', 'contact_agent'])).toEqual({
      action: 'tools',
      agentRef: '019a303e',
      tools: ['contact_agent'],
      requestId: 'generated',
    })
    const disabled = command(['tools', '019a303e'])
    if (disabled.action !== 'tools') throw new Error('Expected tools command')
    expect(commandRequest(disabled, 'local-token').init.body).toBe(
      JSON.stringify({ tools: [], requestId: 'generated' }),
    )
  })
  it('requires an explicit tools request ID and its original positive version together', () => {
    const args = ['tools', '019a303e']
    expect(() => command(args, { 'request-id': 'edit' })).toThrow('together')
    expect(() => command(args, { 'expected-version': '1' })).toThrow('together')
    for (const version of ['', '0', '-1', '1.5', 'bogus', '9007199254740993'])
      expect(() => command(args, { 'request-id': 'edit', 'expected-version': version })).toThrow(
        '--expected-version',
      )
  })
  it('accepts only a full agent UUID for retryable tools edits', () => {
    const flags = { 'request-id': 'edit', 'expected-version': '1' }
    for (const ref of ['019a303e', agentId.slice(0, 18)])
      expect(() => command(['tools', ref], flags)).toThrow('UUID')
    expect(command(['tools', agentId], flags)).toMatchObject({
      agentRef: agentId,
      expectedVersion: 1,
    })
  })
  it('parses agent visibility, creation and credential management commands', () => {
    expect(command(['list'])).toEqual({ action: 'list' })
    expect(() => command(['create', '  '])).toThrow('displayName')
    expect(command(['create', 'Second agent'])).toEqual({
      action: 'create',
      request: { requestId: 'generated', displayName: 'Second agent' },
    })
    expect(
      command(['credentials', 'add'], { provider: 'openai', 'key-from-env': 'OPENAI_API_KEY' }),
    ).toEqual({
      action: 'credentials/add',
      provider: 'openai',
      keyFromEnv: 'OPENAI_API_KEY',
      requestId: 'generated',
    })
    expect(command(['credentials', 'login'], { provider: 'openai' })).toEqual({
      action: 'credentials/login',
      provider: 'openai',
      requestId: 'generated',
    })
    expect(command(['credentials', 'list'])).toEqual({ action: 'credentials/list' })
    for (const action of ['assign', 'unassign'])
      expect(() => command(['credentials', action, agentId, 'second'])).toThrow()
    expect(command(['credentials', 'revoke', agentId])).toEqual({
      action: 'credentials/revoke',
      credentialId: agentId,
    })
    expect(() => command(['credentials', 'add'], {})).toThrow()
    expect(command(['credentials', 'add'], { provider: 'openrouter' })).toMatchObject({
      provider: 'openrouter',
    })
    for (const provider of ['OpenAI', 'with space', 'a'.repeat(65)]) {
      expect(() => command(['credentials', 'add'], { provider })).toThrow()
    }
    expect(command(['credentials', 'login'], { provider: 'xai' })).toMatchObject({
      action: 'credentials/login',
      provider: 'xai',
    })
    expect(() => command(['credentials', 'login'], { provider: 'groq' })).toThrow(
      'No subscription login for groq',
    )
  })

  it('preserves credential-shaped registration request IDs without rewriting their identity', () => {
    const requestId = `sk-${'x'.repeat(32)}`
    for (const action of ['add', 'login']) {
      expect(
        command(['credentials', action], { provider: 'openai', 'request-id': requestId }),
      ).toMatchObject({ requestId })
    }
  })

  it('sends credentials only in the body, never a path or redirect', () => {
    const parsed = command(['credentials', 'add'], { provider: 'openai' })
    if (parsed.action === 'help') throw new Error('Unexpected help')
    const request = commandRequest(parsed, 'token', '{"secret":"private-key"}')
    expect(request.url).toBe(`${LOCAL_WORKER_URL}/cli/credentials/add`)
    expect(request.init.body).toBe('{"secret":"private-key"}')
    expect(request.init.redirect).toBe('error')
  })
  it('asks for help with no arguments or --help', () => {
    expect(command([])).toEqual({ action: 'help' })
    expect(command(['send', '019a303e', 'Hi'], { help: true })).toEqual({ action: 'help' })
  })

  it('accepts local credential bootstrap without putting keys in arguments or the URL', () => {
    const parsed = command(['dev', 'seed-credentials'])
    expect(parsed).toEqual({ action: 'dev/seed-credentials' })
    if (parsed.action !== 'dev/seed-credentials') throw new Error('Unexpected command')
    const request = commandRequest(parsed, 'local-token', '{"openai":"opaque-provider-key"}')
    expect(request.url).toBe('http://127.0.0.1:5173/cli/dev/seed-credentials')
    expect(request.init.body).toBe('{"openai":"opaque-provider-key"}')
  })

  it('reads seed, snapshot, and cancel', () => {
    expect(command(['seed'])).toEqual({ action: 'seed' })
    expect(command(['snapshot', '019a303e'])).toEqual({
      action: 'snapshot',
      agentRef: '019a303e',
    })
    expect(command(['cancel', agentId])).toEqual({ action: 'cancel', agentRef: agentId })
  })

  it('reads the consistency report and check commands', () => {
    expect(command(['consistency'])).toEqual({ action: 'consistency' })
    const check = command(['consistency', 'check'])
    expect(check).toEqual({ action: 'consistency/check' })
    if (check.action === 'help') throw new Error('Expected a command')
    expect(commandRequest(check, 'token').url).toBe(`${LOCAL_WORKER_URL}/cli/consistency/check`)
    expect(() => command(['consistency', 'now'])).toThrow()
  })

  it('reads the lifecycle moves and sends each to its own adapter path', () => {
    for (const action of ['pause', 'resume', 'archive', 'restore', 'delete'] as const) {
      const parsed = command([action, '019a303e'])
      expect(parsed).toEqual({ action, agentRef: '019a303e' })
      if (parsed.action === 'help') throw new Error('Expected a command')
      expect(commandRequest(parsed, 'token').url).toBe(`${LOCAL_WORKER_URL}/cli/${action}/019a303e`)
    }
    expect(() => command(['pause'])).toThrow()
    expect(() => command(['pause', '019a303e', 'extra'])).toThrow()
  })

  it('lists notifications and acknowledges exact sequences with validated bounded arguments', () => {
    const parsed = command(['notifications', '019a303e'], {
      before: '42',
      limit: '2',
      unread: true,
    })
    expect(parsed).toEqual({
      action: 'notifications',
      agentRef: '019a303e',
      query: { before: 42, limit: 2, unreadOnly: true },
    })
    if (parsed.action !== 'notifications') throw new Error('Unexpected command')
    expect(commandRequest(parsed, 'token')).toMatchObject({
      url: `${LOCAL_WORKER_URL}/cli/notifications/019a303e`,
      init: { body: JSON.stringify(parsed.query) },
    })
    const read = command(['notification-read', '019a303e', '41'])
    expect(read).toEqual({
      action: 'notification-read',
      agentRef: '019a303e',
      request: { seq: 41 },
    })
    if (read.action !== 'notification-read') throw new Error('Unexpected command')
    expect(commandRequest(read, 'token')).toMatchObject({
      url: `${LOCAL_WORKER_URL}/cli/notification-read/019a303e`,
      init: { body: '{"seq":41}' },
    })
    for (const value of ['0', '-1', '1.5', 'abc', '9007199254740992']) {
      expect(() => command(['notification-read', '019a303e', value])).toThrow()
      expect(() => command(['notifications', '019a303e'], { before: value })).toThrow()
    }
    for (const limit of ['0', '101', '1.5', 'abc'])
      expect(() => command(['notifications', '019a303e'], { limit })).toThrow()
  })

  it('reads a message with its request ID, steering, and event output', () => {
    expect(
      command(['send', agentId, 'Hello'], { 'request-id': 'r1', steer: true, events: true }),
    ).toEqual({
      action: 'send',
      agentRef: agentId,
      message: { requestId: 'r1', content: 'Hello', whenBusy: 'steer' },
      events: true,
    })
    expect(command(['send', '019a303e', 'Hello'])).toEqual({
      action: 'send',
      agentRef: '019a303e',
      message: { requestId: 'generated', content: 'Hello', whenBusy: 'followUp' },
      events: false,
    })
  })

  it('generates a canonical v7 request ID by default', () => {
    const result = toCommand({ positionals: ['send', '019a303e', 'Hello'], values: {} })
    expect(result).toMatchObject({
      action: 'send',
      message: {
        requestId: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        ),
      },
    })
  })

  it.each([
    [['deploy'], /Invalid command or arguments; see pnpm agent --help/],
    [['notifications'], /Invalid command or arguments; see pnpm agent --help/],
    [['notification-read', '019a303e'], /Invalid command or arguments; see pnpm agent --help/],
    [['seed', '019a303e'], /Unexpected arguments/],
    [['send', '019a303e'], /Unexpected arguments/],
    [['snapshot', 'Not A Ref!'], TypeError],
    [['send', '019a303e', ''], TypeError],
  ])('refuses %j', (positionals, error) => {
    expect(() => command(positionals)).toThrow(error)
  })
})

describe('commandRequest', () => {
  it('posts each command to its adapter path with the token', () => {
    const send = commandRequest(
      {
        action: 'send',
        agentRef: '019a303e',
        message: { requestId: 'r1', content: 'Hello', whenBusy: 'followUp' },
        events: false,
      },
      'secret',
    )
    const seed = commandRequest({ action: 'seed' }, 'secret')

    expect(send).toEqual({
      url: `${LOCAL_WORKER_URL}/cli/send/019a303e`,
      init: {
        method: 'POST',
        headers: { authorization: 'Bearer secret', 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: 'r1', content: 'Hello', whenBusy: 'followUp' }),
        redirect: 'error',
      },
    })
    expect(seed).toMatchObject({ url: `${LOCAL_WORKER_URL}/cli/seed`, init: { body: undefined } })
  })
})
