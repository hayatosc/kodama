/**
 * Local agent management, authentication and streamed conversation through the dev-only adapter.
 *
 * @see docs/agents.md — Local agent CLI
 *
 * @module
 */
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { MAX_ARTIFACT_BYTES } from '../src/extensions.ts'
import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { text } from 'node:stream/consumers'
import { apiKeyRegistration, loginRegistration } from '../src/credentials/local-login.ts'
import { CLI_OPTIONS, commandRequest, toCommand, USAGE } from './command.ts'
import { readMcpInput } from './mcp-input.ts'
import { loginMcp, openMcpBrowser } from './mcp-login.ts'
import { LOCAL_WORKER_URL } from './command.ts'
import { readLocalToken } from './token.ts'
import { printStream, terminalSafe } from './stream.ts'

async function main(): Promise<void> {
  let args
  try {
    args = parseArgs({ allowPositionals: true, options: CLI_OPTIONS })
  } catch {
    throw new Error(
      'Invalid arguments. See pnpm agent --help; never pass credentials as arguments.',
    )
  }
  const command = toCommand(args)
  if (command.action === 'help') {
    console.log(USAGE)
    return
  }
  const token = readLocalToken()
  if (command.action === 'mcp' && command.operation === 'login') {
    if (!command.serverId) throw new Error('MCP server ID is required')
    const abort = new AbortController()
    const cancel = () => abort.abort()
    process.once('SIGINT', cancel)
    process.once('SIGTERM', cancel)
    try {
      const result = await loginMcp({
        serverId: command.serverId,
        port: command.callbackPort,
        issuer: command.issuer,
        scope: command.scope,
        requestId: command.requestId,
        initialTokenId: command.initialTokenId,
        signal: abort.signal,
        async auth(input) {
          const response = await fetch(`${LOCAL_WORKER_URL}/cli/mcp/auth`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
            redirect: 'error',
            signal: AbortSignal.timeout(30_000),
          })
          if (!response.ok)
            throw new Error(
              'MCP authorization failed. Check AS loopback support and client registration, then start a new login.',
            )
          return response.json()
        },
        open: openMcpBrowser,
        notify: (message) => console.error(message),
      })
      console.log(terminalSafe(JSON.stringify(result, null, 2)))
      return
    } finally {
      process.off('SIGINT', cancel)
      process.off('SIGTERM', cancel)
    }
  }
  if (command.action === 'send') {
    console.error(`agent=${command.agentRef} requestId=${command.message.requestId}`)
  }
  let credentialJson: string | undefined
  if (command.action === 'mcp' && command.stdin) {
    if (process.stdin.isTTY)
      throw new Error('Pipe MCP request JSON on stdin; secrets must not be arguments')
    credentialJson = await readMcpInput(process.stdin)
  }
  // Typed keys would echo on screen and stay in the terminal's scrollback.
  if (command.action === 'dev/seed-credentials' && process.stdin.isTTY)
    throw new Error('Pipe the provider keys JSON on stdin; interactive key input is disabled.')
  if (command.action === 'credentials/add') {
    if (!command.keyFromEnv && process.stdin.isTTY)
      throw new Error(
        'Pipe the key on stdin or use --key-from-env; interactive key input is disabled.',
      )
    credentialJson = apiKeyRegistration(
      command.provider,
      command.requestId,
      command.keyFromEnv ? (process.env[command.keyFromEnv] ?? '') : await text(process.stdin),
    )
  }
  if (command.action === 'credentials/login') {
    const identityRequest = commandRequest({ action: 'credentials/installation' }, token)
    const identity = await fetch(identityRequest.url, identityRequest.init)
    if (!identity.ok)
      throw new Error('Cannot initialize the local installation; start pnpm dev:agents first.')
    const seed: unknown = await identity.json()
    if (
      typeof seed !== 'object' ||
      seed === null ||
      !('installId' in seed) ||
      typeof seed.installId !== 'string'
    )
      throw new Error('Invalid local installation response')
    const abort = new AbortController()
    const cancel = () => abort.abort()
    process.once('SIGINT', cancel)
    try {
      credentialJson = await loginRegistration(
        seed.installId,
        command.requestId,
        {
          signal: abort.signal,
          notify(event) {
            if (event.type === 'auth_url') console.error(`Open in your browser: ${event.url}`)
            if (event.type === 'device_code') {
              console.error(`Open ${event.verificationUri}`)
              console.error(`Code: ${event.userCode}`)
            }
          },
          async prompt(prompt) {
            const reader = createInterface({
              input: process.stdin,
              output: new Writable({
                write(_chunk, _encoding, callback) {
                  callback()
                },
              }),
              terminal: process.stdin.isTTY,
            })
            reader.once('SIGINT', cancel)
            try {
              if (prompt.type === 'select') {
                console.error(prompt.message)
                for (const option of prompt.options)
                  console.error(`  ${option.id} — ${option.label}`)
                const answer = (await reader.question('', { signal: prompt.signal })).trim()
                return answer || prompt.options[0]?.id || ''
              }
              if (prompt.type === 'text') {
                console.error(prompt.message)
                return (await reader.question('', { signal: prompt.signal })).trim()
              }
              if (prompt.type !== 'manual_code') throw new Error('Unsupported login prompt')
              console.error('Paste the final redirect URL (input is hidden):')
              return await reader.question('', { signal: prompt.signal })
            } finally {
              reader.close()
            }
          },
        },
        command.provider,
      )
    } finally {
      process.off('SIGINT', cancel)
    }
  }
  let artifact: { filename: string; bytes: Uint8Array } | undefined
  if (command.action === 'artifact-upload') {
    try {
      const stat = statSync(command.path)
      if (!stat.isFile() || stat.size > MAX_ARTIFACT_BYTES)
        throw new Error('Upload must be a file of at most 10 MiB')
      const bytes = readFileSync(command.path)
      if (bytes.byteLength > MAX_ARTIFACT_BYTES) throw new Error('Upload exceeds 10 MiB')
      artifact = { filename: basename(command.path), bytes }
    } catch (error) {
      throw new Error(
        'Cannot upload file. Choose a readable regular file of at most 10 MiB. See pnpm agent --help.',
        { cause: error },
      )
    }
  }
  const { url, init } = commandRequest(
    command,
    token,
    command.action === 'dev/seed-credentials' ? await text(process.stdin) : credentialJson,
    artifact,
  )
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    throw new Error('Cannot reach the local Worker. Start pnpm dev:agents first.', {
      cause: error,
    })
  }
  if (!response.ok) {
    if (
      command.action.startsWith('credentials/') ||
      command.action === 'dev/seed-credentials' ||
      command.action === 'mcp'
    )
      throw new Error(
        `Credential operation failed (${response.status}); check the local Worker, KEK and input.`,
      )
    throw new Error(`RPC failed (${response.status}): ${terminalSafe(await response.text())}`)
  }
  if (command.action === 'artifact-download') {
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > MAX_ARTIFACT_BYTES) throw new Error('Download exceeds 10 MiB')
    writeFileSync(command.path, bytes, { flag: 'wx', mode: 0o600 })
    console.log(`Saved ${bytes.byteLength} bytes to ${command.path}`)
    return
  }
  if (command.action !== 'send') {
    // JSON escapes only C0 controls; model text can still carry C1 and bidi controls.
    console.log(terminalSafe(JSON.stringify(await response.json(), null, 2)))
    return
  }
  if (!response.body) throw new Error('Missing agent response stream')
  await printStream(
    response.body,
    (text) => {
      process.stdout.write(terminalSafe(text))
    },
    command.events,
  )
  console.error(`Completed. History: pnpm agent snapshot ${command.agentRef}`)
}

try {
  await main()
} catch (error) {
  console.error(terminalSafe(error instanceof Error ? error.message : String(error)))
  process.exitCode = 1
}
