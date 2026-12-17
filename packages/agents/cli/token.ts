import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { URL } from 'node:url'

const tokenPath = new URL('../.cloudflare/cli-token', import.meta.url)

export function createLocalToken(path: URL = tokenPath): string {
  const token = randomUUID()
  mkdirSync(new URL('.', path), { recursive: true })
  writeFileSync(path, token, { mode: 0o600 })
  chmodSync(path, 0o600)
  return token
}

export function readLocalToken(path: URL = tokenPath): string {
  try {
    const token = readFileSync(path, 'utf8').trim()
    if (!token) throw new Error('Empty CLI token')
    return token
  } catch {
    throw new Error('Start the local Worker first: pnpm dev:agents')
  }
}
