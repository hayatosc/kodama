import { readFileSync } from 'node:fs'
import { changes, git } from './review.mjs'

const endpoint = 'https://kodama.hayatosc.dev/api/reviewer'

export function connection(env, request = fetch) {
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL)
  url.searchParams.set('audience', endpoint)
  let pending
  let renewAt = 0
  async function identity() {
    const response = await request(url, {
      headers: { Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) throw new Error('GitHub Actions identity unavailable')
    const { value } = await response.json()
    if (!value || typeof value !== 'string') throw new Error('Missing GitHub Actions identity')
    return value
  }
  return async (payload) => {
    if (!pending || Date.now() >= renewAt) {
      renewAt = Date.now() + 180000
      pending = identity()
    }
    const response = await request(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await pending}` },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(150000),
    })
    if (!response.ok) throw new Error(`Kodama ${payload.op} failed (HTTP ${response.status})`)
    return response.json()
  }
}

function commit(sha) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Expected a full GitHub commit ID')
  return sha
}

export function reviewBase(base, head, previousHead) {
  const original = git('merge-base', commit(base), commit(head)).trim()
  if (!previousHead || previousHead === head) return original
  try {
    if (git('merge-base', commit(previousHead), head).trim() !== previousHead) return original
  } catch {
    return original
  }
  const full = new Map(changes(original, head).map((file) => [file.path, file.lines]))
  for (const file of changes(previousHead, head)) {
    const allowed = full.get(file.path)
    if (!allowed || !file.lines.RIGHT.isSubsetOf(allowed.RIGHT)) return original
    if (
      file.lines.LEFT.size &&
      git(
        'diff',
        '--name-only',
        '--no-ext-diff',
        '--no-textconv',
        original,
        previousHead,
        '--',
        file.path,
      )
    )
      return original
  }
  return previousHead
}

export async function execute({ event, send, runReview }) {
  const pr = event.pull_request
  if (
    !pr ||
    pr.draft ||
    pr.state !== 'open' ||
    pr.user.type === 'Bot' ||
    pr.head.repo?.id !== pr.base.repo.id
  )
    return
  try {
    const start = await send({ op: 'start' })
    if (start.skipped) return
    const { head, base, previousHead, settings, ci } = start
    if (pr.head.sha !== head) throw new Error('Pull request changed before review')
    const report =
      previousHead === head
        ? undefined
        : await runReview({
            base: reviewBase(base, head, previousHead),
            head,
            ci,
            complete: (input) => send({ op: 'turn', turn: { ...input, ...settings } }),
            progress: (phase) => send({ op: 'progress', phase }),
          })
    const result = await send({ op: 'finish', findings: report?.findings })
    console.log(`Kodama: ${result.total} findings, ${result.open} awaiting a response`)
    return result
  } catch (error) {
    await send({ op: 'fail' }).catch(() => console.error('Could not record review failure'))
    throw error
  }
}

if (import.meta.main) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
  const { runReview } = await import('./engine.mjs')
  try {
    await execute({ event, send: connection(process.env), runReview })
  } catch (error) {
    console.error(
      error instanceof Error && /^Kodama \w+ failed \(HTTP \d+\)$/.test(error.message)
        ? error.message
        : 'Kodama review failed before all results were delivered',
    )
    process.exitCode = 1
  }
}
