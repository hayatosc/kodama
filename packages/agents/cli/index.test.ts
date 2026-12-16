/**
 * Exercise the real Node CLI entrypoint, including argument parsing and exit handling.
 * Only filesystem token access and HTTP transport are mocked.
 *
 * @module
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import { text } from 'node:stream/consumers'
import { join } from 'node:path'
import { endpointToken } from '../src/testing/endpoint-token.ts'
import { USAGE } from './command.ts'
import { readLocalToken } from './token.ts'

vi.mock('node:fs', { spy: true })
vi.mock('node:stream/consumers', () => ({ text: vi.fn() }))

const prompt = vi.hoisted(() => vi.fn<() => Promise<string>>())
vi.mock('node:readline/promises', () => ({
  createInterface: () => ({ question: prompt, once() {}, close() {} }),
}))

vi.mock('./token.ts', () => ({ readLocalToken: vi.fn(() => 'local-secret') }))

const originalArgv = process.argv
const originalExitCode = process.exitCode
const fetchMock = vi.fn<typeof fetch>()
const writeMock = vi.fn<typeof process.stdout.write>()

beforeEach(() => {
  vi.resetModules()
  vi.mocked(readLocalToken).mockReset().mockReturnValue('local-secret')
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  writeMock.mockReset().mockReturnValue(true)
  vi.spyOn(process.stdout, 'write').mockImplementation(writeMock)
  process.exitCode = undefined
})

afterEach(() => {
  process.argv = originalArgv
  process.exitCode = originalExitCode
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function run(...args: string[]) {
  process.argv = ['node', 'cli/index.ts', ...args]
  await import('./index.ts')
}

describe('CLI entrypoint', () => {
  it.each([
    ['credentials', 'add', '--provider', 'openai'],
    ['dev', 'seed-credentials'],
  ])(
    'awaits piped input for %s %s instead of reading a nonblocking descriptor',
    async (...args) => {
      vi.mocked(text).mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
        return args[0] === 'credentials' ? 'test-piped-key\n' : '{"openai":"test-piped-key"}'
      })
      fetchMock.mockResolvedValue(Response.json({ ok: true }))
      await run(...args)
      expect(process.exitCode).toBeUndefined()
      expect(text).toHaveBeenCalledWith(process.stdin)
      expect(readFileSync).not.toHaveBeenCalledWith(0, 'utf8')
      expect(fetchMock).toHaveBeenCalledOnce()
    },
  )

  it('refuses to read provider keys from an interactive terminal', async () => {
    const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
    try {
      await run('dev', 'seed-credentials')
    } finally {
      if (tty) Object.defineProperty(process.stdin, 'isTTY', tty)
      else Reflect.deleteProperty(process.stdin, 'isTTY')
    }
    expect(process.exitCode).toBe(1)
    expect(text).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('uploads a binary file without encoding it as text', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kodama-artifacts-'))
    try {
      const path = join(dir, 'opaque.zip')
      const bytes = new Uint8Array([80, 75, 5, 6, 0, 255, 128])
      writeFileSync(path, bytes)
      fetchMock.mockResolvedValue(Response.json({ artifactId: 'saved' }))
      await run('artifacts', 'upload', 'assistant', path, '--media-type', 'application/zip')
      expect(process.exitCode).toBeUndefined()
      const call = fetchMock.mock.calls[0]
      if (!call) throw new Error('Missing upload')
      const form = await new Request('http://localhost', call[1]).formData()
      const file = form.get('file')
      if (!file || typeof file === 'string') throw new Error('Missing file')
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes)
      expect(form.get('filename')).toBe('opaque.zip')
      expect(form.get('mediaType')).toBe('application/zip')
    } finally {
      rmSync(dir, { recursive: true })
    }
  })

  it.each(['missing', 'directory', 'unreadable'])(
    'explains %s upload paths without connecting',
    async (kind) => {
      const dir = mkdtempSync(join(tmpdir(), 'kodama-artifacts-'))
      try {
        const path = kind === 'directory' ? dir : join(dir, 'input.bin')
        if (kind === 'unreadable') {
          writeFileSync(path, new Uint8Array([0, 255]))
          vi.mocked(readFileSync).mockImplementationOnce(() => {
            throw new Error('EACCES: permission denied, read')
          })
        }
        await run(
          'artifacts',
          'upload',
          'assistant',
          path,
          '--media-type',
          'application/octet-stream',
        )
        expect(process.exitCode).toBe(1)
        expect(console.error).toHaveBeenCalledWith(
          'Cannot upload file. Choose a readable regular file of at most 10 MiB. See pnpm agent --help.',
        )
        expect(fetchMock).not.toHaveBeenCalled()
        expect(console.log).not.toHaveBeenCalled()
      } finally {
        rmSync(dir, { recursive: true })
      }
    },
  )

  it('downloads binary bytes to a private new file, never terminal output or an existing path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kodama-artifacts-'))
    try {
      const path = join(dir, 'image.png')
      const bytes = new Uint8Array([137, 80, 78, 71, 0, 255, 128])
      fetchMock.mockImplementation(async () => new Response(bytes))
      await run('artifacts', 'download', 'assistant', 'file-id', path)
      expect(process.exitCode).toBeUndefined()
      expect(new Uint8Array(readFileSync(path))).toEqual(bytes)
      expect(writeMock).not.toHaveBeenCalled()
      vi.resetModules()
      await run('artifacts', 'download', 'assistant', 'file-id', path)
      expect(process.exitCode).toBe(1)
      expect(new Uint8Array(readFileSync(path))).toEqual(bytes)
    } finally {
      rmSync(dir, { recursive: true })
    }
  })
  it('preserves safe command errors while refusing unsupported login providers', async () => {
    await run('credentials', 'login', '--provider', 'xai')
    expect(process.exitCode).toBe(1)
    expect(console.error).toHaveBeenCalledWith('ChatGPT login requires --provider openai')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    { type: 'bEaReR', accepted: true },
    { type: 'Bearer', status: 201, accepted: false },
    { type: 'Bearer', status: 202, accepted: false },
    { type: 'Bearer', wrongNonce: true, accepted: false },
    { type: undefined, accepted: false },
    { type: 'MAC', accepted: false },
    { type: 17, accepted: false },
  ])(
    'registers only a completed and bound Bearer grant (%j)',
    async ({ type, accepted, status = 200, wrongNonce = false }) => {
      const id = '019a0000-0000-7000-8000-000000000001'
      let nonce: string | null = null
      fetchMock.mockImplementation(async (input) => {
        const url = input instanceof Request ? input.url : input.toString()
        if (url.endsWith('/credentials/installation')) return Response.json({ installId: id })
        if (url.endsWith('/credentials/add')) return Response.json({ credentialId: id })
        if (url.startsWith('https://auth.openai.com/'))
          return Response.json(
            {
              access_token: 'oauth-only-access',
              token_type: type,
              refresh_token: 'oauth-only-refresh',
              id_token: endpointToken(wrongNonce ? 'other-login' : nonce, 'issued-client'),
              expires_in: 3600,
              scope: 'openid chatgpt.tokens.use.direct',
            },
            { status },
          )
        throw new Error('Unexpected endpoint')
      })
      prompt.mockImplementation(async () => {
        const message: unknown = vi
          .mocked(console.error)
          .mock.calls.find(
            ([value]) => typeof value === 'string' && value.startsWith('Open in your browser:'),
          )?.[0]
        if (typeof message !== 'string') throw new Error('Missing authorization URL')
        const url = new URL(message.replace('Open in your browser: ', ''))
        nonce = url.searchParams.get('nonce')
        expect(nonce).toBeTruthy()
        expect(url.searchParams.get('ext_agent_host_id')).toBe(`urn:uuid:${id}`)
        return `http://127.0.0.1:1455/auth/callback?code=test-code&state=${url.searchParams.get('state')}&client_id=issued-client`
      })
      await run('credentials', 'login', '--provider', 'openai')
      if (!accepted) {
        expect(process.exitCode).toBe(1)
        expect(
          fetchMock.mock.calls.map(([url]) => (url instanceof Request ? url.url : url.toString())),
        ).toEqual([
          'http://127.0.0.1:5173/cli/credentials/installation',
          'https://auth.openai.com/api/accounts/oauth/token',
        ])
        expect(console.error).toHaveBeenCalledWith(
          'ChatGPT login failed [stage=token_exchange; category=invalid_token_response]. Start a fresh login.',
        )
        const output = JSON.stringify([
          vi.mocked(console.error).mock.calls,
          vi.mocked(console.log).mock.calls,
        ])
        expect(output).not.toMatch(/oauth-only-(?:access|refresh)/u)
        return
      }
      expect(process.exitCode, JSON.stringify(vi.mocked(console.error).mock.calls)).toBeUndefined()
      expect(fetchMock).toHaveBeenCalledWith(
        'http://127.0.0.1:5173/cli/credentials/add',
        expect.objectContaining({ body: expect.stringContaining('oauth_subscription') }),
      )
      expect(
        fetchMock.mock.calls.some(([url]) =>
          (url instanceof Request ? url.url : url.toString()).endsWith('/seed'),
        ),
      ).toBe(false)
      expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain('oauth-only-access')
    },
  )

  it('registers an explicit environment key without printing it, even on a reflecting HTTP error', async () => {
    vi.stubEnv('CLI_TEST_KEY', 'private-test-api-key')
    fetchMock.mockResolvedValue(new Response('private-test-api-key', { status: 400 }))
    await run('credentials', 'add', '--provider', 'openai', '--key-from-env', 'CLI_TEST_KEY')
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:5173/cli/credentials/add',
      expect.objectContaining({ body: expect.stringContaining('private-test-api-key') }),
    )
    expect(process.exitCode).toBe(1)
    expect(console.log).not.toHaveBeenCalled()
    expect(console.error).toHaveBeenCalledWith(
      'Credential operation failed (400); check the local Worker, KEK and input.',
    )
  })

  it('does not echo an accidentally supplied key argument', async () => {
    await run('credentials', 'add', '--provider', 'openai', '--key', 'private-test-api-key')
    expect(console.error).toHaveBeenCalledWith(
      'Invalid arguments. See pnpm agent --help; never pass credentials as arguments.',
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('prints help without reading credentials or connecting', async () => {
    await run('--help')
    expect(console.log).toHaveBeenCalledWith(USAGE)
    expect(readLocalToken).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(process.exitCode).toBeUndefined()
  })

  it.each([['--unknown'], ['send', 'assistant'], ['bogus']])(
    'rejects invalid arguments %j before connecting',
    async (...args) => {
      await run(...args)
      expect(process.exitCode).toBe(1)
      expect(console.error).toHaveBeenCalled()
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it('reports a missing token without connecting', async () => {
    vi.mocked(readLocalToken).mockImplementation(() => {
      throw new Error('Start the local Worker first: pnpm dev:agents')
    })
    await run('seed')
    expect(console.error).toHaveBeenCalledWith('Start the local Worker first: pnpm dev:agents')
    expect(process.exitCode).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['seed', 'snapshot', 'cancel'])('posts %s and prints its result', async (action) => {
    fetchMock.mockResolvedValue(Response.json({ ok: true }))
    await run(action, ...(action === 'seed' ? [] : ['assistant']))
    expect(fetchMock).toHaveBeenCalledWith(
      `http://127.0.0.1:5173/cli/${action}${action === 'seed' ? '' : '/assistant'}`,
      expect.objectContaining({
        method: 'POST',
        headers: { authorization: 'Bearer local-secret', 'content-type': 'application/json' },
        redirect: 'error',
      }),
    )
    expect(console.log).toHaveBeenCalledWith(JSON.stringify({ ok: true }, null, 2))
    expect(process.exitCode).toBeUndefined()
  })

  it('prints results without raw C1 or bidi controls from model text', async () => {
    const reply = 'safe\u009b31m\u202egnp.exe\u007f'
    fetchMock.mockResolvedValue(Response.json({ messages: [{ role: 'assistant', text: reply }] }))
    await run('snapshot', 'assistant')
    const printed = String(vi.mocked(console.log).mock.calls[0]?.[0])
    expect(printed).not.toMatch(/[\u007f-\u009f\u202e]/u)
    expect(JSON.parse(printed)).toEqual({ messages: [{ role: 'assistant', text: reply }] })
  })

  it('reports HTTP error text without raw C1 or bidi controls', async () => {
    const reply = 'safe\u009b31m\u202egnp.exe\u007f'
    fetchMock.mockResolvedValue(new Response(`bad ${reply}`, { status: 500 }))
    await run('snapshot', 'assistant')
    expect(console.error).toHaveBeenCalledWith(
      'RPC failed (500): bad safe\\u009b31m\\u202egnp.exe\\u007f',
    )
  })

  it.each(['[]', '{"test-private-value"'])(
    'rejects invalid MCP stdin locally without exposing it: %s',
    async (input) => {
      vi.spyOn(process.stdin, Symbol.asyncIterator).mockReturnValueOnce(
        Readable.from([Buffer.from(input)])[Symbol.asyncIterator](),
      )
      await run('mcp', 'add')
      expect(process.exitCode).toBe(1)
      expect(console.error).toHaveBeenCalledExactlyOnceWith('MCP input must be a JSON object')
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it('rejects malformed UTF-8 inside an otherwise valid MCP JSON string before fetch', async () => {
    vi.spyOn(process.stdin, Symbol.asyncIterator).mockReturnValueOnce(
      Readable.from([
        Buffer.from('{"name":"private-fixture'),
        Buffer.from([0xff]),
        Buffer.from('"}'),
      ])[Symbol.asyncIterator](),
    )
    await run('mcp', 'add')
    expect(process.exitCode).toBe(1)
    expect(console.error).toHaveBeenCalledExactlyOnceWith('MCP input must be valid UTF-8')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('accepts 65536 raw MCP bytes with a UTF-8 character split across chunks', async () => {
    const json = '{"name":"茶"}'
    const bytes = Buffer.from(json + ' '.repeat(65_536 - Buffer.byteLength(json)))
    const split = bytes.indexOf('茶') + 1
    vi.spyOn(process.stdin, Symbol.asyncIterator).mockReturnValueOnce(
      Readable.from([bytes.subarray(0, split), bytes.subarray(split)])[Symbol.asyncIterator](),
    )
    fetchMock.mockResolvedValue(Response.json({ ok: true }))
    await run('mcp', 'add')
    expect(process.exitCode).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ body: JSON.stringify({ name: '茶', operation: 'add' }) }),
    )
  })

  it('stops on the first excess MCP byte without fetching or echoing stdin', async () => {
    let readPastLimit = false
    async function* chunks(): AsyncGenerator<Uint8Array, undefined> {
      const json = '{"name":"茶-test-private-value"}'
      yield Buffer.from(json + ' '.repeat(65_536 - Buffer.byteLength(json)))
      yield Buffer.from(' ')
      readPastLimit = true
    }
    vi.spyOn(process.stdin, Symbol.asyncIterator).mockReturnValueOnce(chunks())
    await run('mcp', 'add')
    expect(process.exitCode).toBe(1)
    expect(readPastLimit).toBe(false)
    expect(console.error).toHaveBeenCalledExactlyOnceWith('MCP request exceeds 64 KiB')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reports connection failures', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    await run('seed')
    expect(console.error).toHaveBeenCalledWith(
      'Cannot reach the local Worker. Start pnpm dev:agents first.',
    )
    expect(process.exitCode).toBe(1)
  })

  it('reports HTTP errors without claiming success', async () => {
    fetchMock.mockResolvedValue(new Response('Unauthorized', { status: 401 }))
    await run('seed')
    expect(console.error).toHaveBeenCalledWith('RPC failed (401): Unauthorized')
    expect(console.log).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(1)
  })

  it.each(['assistant', '0190a8e2'])('rejects retryable sends to %s before HTTP', async (ref) => {
    await run('send', ref, 'Hello', '--request-id', 'r1')
    expect(process.exitCode).toBe(1)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('UUID'))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a missing stream', async () => {
    fetchMock.mockResolvedValue(new Response(null))
    await run('send', 'assistant', 'Hello')
    expect(console.error).toHaveBeenCalledWith('Missing agent response stream')
    expect(process.exitCode).toBe(1)
  })

  it('sends the message and prints streamed events', async () => {
    const event = { type: 'submission', record: { status: 'done' } }
    fetchMock.mockResolvedValue(new Response(`data: ${JSON.stringify(event)}\n\n`))
    const id = '0190a8e2-5f1c-7a3b-8c4d-123456789abc'
    await run('send', id, 'Hello', '--request-id', 'r1', '--steer', '--events')
    expect(fetchMock).toHaveBeenCalledWith(
      `http://127.0.0.1:5173/cli/send/${id}`,
      expect.objectContaining({
        body: JSON.stringify({ requestId: 'r1', content: 'Hello', whenBusy: 'steer' }),
      }),
    )
    expect(writeMock).toHaveBeenCalledWith(`${JSON.stringify(event)}\n`)
    expect(console.error).toHaveBeenCalledWith(`Completed. History: pnpm agent snapshot ${id}`)
    expect(process.exitCode).toBeUndefined()
  })
})

it('sends the MCP login authorization with the CLI token and refuses redirects', async () => {
  vi.doMock('./mcp-login.ts', () => ({
    openMcpBrowser: vi.fn(),
    loginMcp: async (options: { auth: (input: unknown) => Promise<unknown> }) =>
      options.auth({ operation: 'begin-loopback' }),
  }))
  try {
    fetchMock.mockResolvedValue(Response.json({ ok: true }))
    await run('mcp', 'login', '0190f7a0-0000-7000-8000-000000000000')
    expect(process.exitCode).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:5173/cli/mcp/auth',
      expect.objectContaining({
        method: 'POST',
        headers: { Authorization: 'Bearer local-secret', 'Content-Type': 'application/json' },
        redirect: 'error',
      }),
    )
  } finally {
    vi.doUnmock('./mcp-login.ts')
  }
})
