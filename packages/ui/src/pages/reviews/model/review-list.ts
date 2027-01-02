export const reviewFilters = ['進行中', '未対応', 'レビュー中', '完了', 'スキップ', '失敗'] as const
export type ReviewFilter = (typeof reviewFilters)[number]
export type ReviewListState = { repo: string; filter: ReviewFilter; query: string; top: number }

export function initialReviewList(filter: ReviewFilter = reviewFilters[0]): ReviewListState {
  return { repo: '', filter, query: '', top: 0 }
}
