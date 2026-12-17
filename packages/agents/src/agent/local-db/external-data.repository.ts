import type { LocalDb } from './local.ts'
import { queries } from './queries/index.ts'

export const KNOWN_URL_LIMIT = 1000

export function markContact(local: LocalDb, root: string, reason: string, eligibleThrough: number) {
  queries.insertExternalData.runSync(local.sql, {
    root,
    reason,
    eligibleThrough,
    contactedAt: Date.now(),
  })
}

export function contactBoundary(local: LocalDb, root: string): number | undefined {
  return queries.getExternalData.runSync(local.sql, { root })?.eligibleThrough
}

export function grantUrls(
  local: LocalDb,
  root: string,
  source: 'owner' | 'search' | 'page',
  urls: readonly string[],
  now = Date.now(),
): void {
  if (urls.length === 0) return
  local.transactionSync(() => {
    for (const url of new Set(urls)) {
      queries.insertKnownUrlUpsert.runSync(local.sql, { root, url, source, grantedAt: now })
    }
    queries.deleteTrimKnownUrls.runSync(local.sql, { root, offset: KNOWN_URL_LIMIT })
  })
}

export function isKnownUrl(local: LocalDb, root: string, url: string): boolean {
  return queries.getKnownUrl.runSync(local.sql, { root, url }) !== null
}

export function admitWeb(
  local: LocalDb,
  request: {
    root: string
    tool: 'web_search' | 'web_fetch'
    argument: string
  },
): void {
  local.transactionSync(() => {
    if (request.tool === 'web_fetch' && !isKnownUrl(local, request.root, request.argument))
      throw new Error('unverified_url')
  })
}
