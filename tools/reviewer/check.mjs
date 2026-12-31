import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

function requireAncestor(commit, descendant) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new Error('Expected a full commit ID')
  execFileSync('git', ['merge-base', '--is-ancestor', commit, descendant])
}

export function check(review, response) {
  if (response.head !== review.head) throw new Error('Response is for a different review head')
  requireAncestor(review.head, 'HEAD')
  const pending = new Set(review.findings.map((f) => f.id))
  if (pending.size !== review.findings.length) throw new Error('Duplicate finding ID')
  const blocked = []
  for (const { id, status, commit, evidence } of response.decisions) {
    if (!pending.delete(id)) throw new Error(`Unknown or repeated decision: ${id}`)
    if (typeof evidence !== 'string' || !evidence.trim()) throw new Error(`Missing evidence: ${id}`)
    switch (status) {
      case 'fixed':
        requireAncestor(commit, 'HEAD')
        if (commit === review.head) throw new Error(`Fix must follow the review: ${id}`)
        requireAncestor(review.head, commit)
        break
      case 'rejected':
        break
      case 'deferred':
      case 'unresolved':
        blocked.push(id)
        break
      default:
        throw new Error(`Invalid decision: ${id}`)
    }
  }
  if (pending.size || blocked.length)
    throw new Error(`Outstanding findings: ${[...pending, ...blocked].join(', ')}`)
}

if (import.meta.main) {
  const [review, response] = process.argv.slice(2)
  if (!review || !response)
    throw new Error('Usage: node tools/reviewer/check.mjs <review.json> <response.json>')
  check(JSON.parse(readFileSync(review, 'utf8')), JSON.parse(readFileSync(response, 'utf8')))
}
