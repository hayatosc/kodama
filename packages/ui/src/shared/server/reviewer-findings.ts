import type { Github, PublishedFinding, ReviewResponse } from './reviewer-github.js'
import type { ReviewFinding, ReviewPrior } from '@kodama/agents/protocol'

type ReviewerDiscussionApi = Pick<Github, 'discussion' | 'isAncestor'>

export async function reviewFindingDecisions(
  api: ReviewerDiscussionApi,
  head: string,
  history: PublishedFinding[],
  replies: ReviewResponse[],
) {
  const answers = new Map<string, string>()
  for (const reply of replies) {
    const body = reply.body.trim()
    if (/^(fixed|rejected|unresolved|deferred)\b/i.test(body)) answers.set(reply.id, body)
  }
  const comparisons = new Map<string, Promise<boolean>>()
  async function ancestor(from: string, to: string) {
    if (from === to) return true
    const key = `${from}:${to}`
    const cached = comparisons.get(key)
    if (cached !== undefined) return cached
    const valid = api.isAncestor(from, to)
    comparisons.set(key, valid)
    return valid
  }
  async function decide({
    id,
    head: source,
    path,
    line,
    severity,
    message,
  }: PublishedFinding): Promise<ReviewFinding> {
    const item = { id, path, line, severity, message }
    const answer = answers.get(id) ?? ''
    const rejection = /^rejected\s+(.+)$/is.exec(answer)?.[1]?.trim()
    const fix = /^fixed\s+([a-f0-9]{40})\s+(.+)$/is.exec(answer)
    const commit = fix?.[1]?.toLowerCase()
    const evidence = fix?.[2]?.trim()
    if (rejection) return { ...item, state: 'rejected', evidence: rejection }
    if (
      commit &&
      evidence &&
      commit !== source &&
      (await ancestor(source, commit)) &&
      (await ancestor(commit, head))
    ) {
      return { ...item, state: 'fixed', evidence }
    }
    return { ...item, state: 'open' }
  }
  const unique = [...new Map(history.map((item) => [item.id, item])).values()]
  const findings: ReviewFinding[] = []
  for (let i = 0; i < unique.length; i += 4)
    findings.push(...(await Promise.all(unique.slice(i, i + 4).map(decide))))
  return findings
}

export async function previousReviewFindings(
  api: ReviewerDiscussionApi,
  author: string,
  head: string,
) {
  const { history, replies } = await api.discussion(author)
  const prior = await reviewFindingDecisions(api, head, history, replies)
  let bytes = 0
  const encoder = new TextEncoder()
  const sides = new Map(history.map(({ id, side }) => [id, side]))
  const context: ReviewPrior[] = []
  for (const item of prior.reverse()) {
    const side = sides.get(item.id)
    const entry = { ...item, ...(side && { side }) }
    const size = encoder.encode(JSON.stringify(entry)).length
    if (bytes + size > 256_000) continue
    bytes += size
    context.push(entry)
  }
  return context.reverse()
}
