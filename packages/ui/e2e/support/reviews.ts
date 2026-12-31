import { readdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ReviewFinding } from '@kodama/agents/protocol'

type StoredReview = { repo: string; number: number; title: string; findings: ReviewFinding[] }

function reviewDatabase(): DatabaseSync {
  const root = process.env.KODAMA_E2E_STATE_ROOT
  if (!root) throw new Error('KODAMA_E2E_STATE_ROOT is not set')
  const folder = path.join(root, 'agents-state', 'v3', 'd1')
  for (const name of readdirSync(folder, { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.sqlite')) continue
    const database = new DatabaseSync(path.join(folder, name), { timeout: 5_000 })
    if (database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'review_runs'").get())
      return database
    database.close()
  }
  throw new Error(`No database with reviews in ${folder}`)
}

export function storeReviews(reviews: readonly StoredReview[]): Disposable {
  const database = reviewDatabase()
  const at = new Date().toISOString()
  const key = at.replace('Z', '000000Z')
  const insert = database.prepare(
    'INSERT OR REPLACE INTO review_runs (repo, pr_number, started_at, updated_at, summary_json, findings_json) VALUES (?, ?, ?, ?, ?, ?)',
  )
  for (const { repo, number, title, findings } of reviews) {
    const summary = {
      provider: 'openai',
      modelId: 'gpt-6.1-terra',
      repo,
      number,
      startedAt: at,
      updatedAt: at,
      title,
      head: 'a'.repeat(40),
      result: {
        total: findings.length,
        open: findings.filter((finding) => finding.state === 'open').length,
      },
    }
    insert.run(repo, number, key, key, JSON.stringify(summary), JSON.stringify(findings))
  }
  return {
    [Symbol.dispose]() {
      const remove = database.prepare('DELETE FROM review_runs WHERE repo = ? AND pr_number = ?')
      for (const { repo, number } of reviews) remove.run(repo, number)
      database.close()
    },
  }
}
