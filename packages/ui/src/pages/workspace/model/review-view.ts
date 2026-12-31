export const REVIEW_FILTERS = {
  active: '進行中',
  open: '未対応',
  reviewing: 'レビュー中',
  done: '完了',
  failed: '失敗',
} as const

type FilterKey = keyof typeof REVIEW_FILTERS

export type ReviewView = {
  filter: (typeof REVIEW_FILTERS)[FilterKey]
  repo: string
  pull?: string | undefined
}

function isFilterKey(value: string | null): value is FilterKey {
  return value !== null && Object.hasOwn(REVIEW_FILTERS, value)
}

export function parseReviewView(params: Pick<URLSearchParams, 'get'>): ReviewView {
  const state = params.get('state')
  return {
    filter: REVIEW_FILTERS[isFilterKey(state) ? state : 'active'],
    repo: params.get('repo') ?? '',
    pull: params.get('pull') ?? undefined,
  }
}

export function reviewViewParams({ filter, repo, pull }: ReviewView): URLSearchParams {
  const params = new URLSearchParams()
  const state = Object.entries(REVIEW_FILTERS).find(([, label]) => label === filter)?.[0]
  if (state && state !== 'active') params.set('state', state)
  if (repo) params.set('repo', repo)
  if (pull) params.set('pull', pull)
  return params
}
