import { formatRelativeTime } from '#widgets/agent-sidebar/index.js'
import type { ReviewFilter } from './review-list.js'
import type {
  AgentCatalog,
  ReviewProgress,
  ReviewSettings,
  ReviewFinding,
  ReviewSummary,
} from '@kodama/agents/protocol'

export const phases: Record<ReviewProgress['phase'], string> = {
  diff: '変更内容を取得',
  initial: '初回レビュー',
  trace: '既存の挙動への影響を調査',
  sweep: '変更ファイルを再確認',
  publish: 'GitHub に指摘を投稿',
}
export const steps = Object.values(phases)
const numberFormat = new Intl.NumberFormat('ja-JP')
export const count = (value: number) => numberFormat.format(value)
export const levels = { high: 'High', medium: 'Medium', low: 'Low' }
export const states = { open: '未対応', fixed: '修正済み', rejected: '却下' }

export function elapsed(start: string, end: number) {
  const seconds = Math.max(0, Math.floor((end - Date.parse(start)) / 1000))
  return seconds < 60 ? `${seconds}秒` : `${Math.floor(seconds / 60)}分${seconds % 60}秒`
}

export const normalized = (value: string) =>
  value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ')

export const keyOf = (run: Pick<ReviewSummary, 'repo' | 'number'>) => `${run.repo} #${run.number}`

export function reviewRows(runs: ReviewSummary[], now: Date) {
  return runs.map((run) => ({
    ...run,
    searchText: normalized(`${keyOf(run)} ${run.title}`),
    age: formatRelativeTime(run.updatedAt, now),
    duration: elapsed(
      run.startedAt,
      'phase' in run.result ? now.getTime() : Date.parse(run.updatedAt),
    ),
    result: 'phase' in run.result ? steps.indexOf(phases[run.result.phase]) : run.result,
  }))
}

export type ReviewRow = ReturnType<typeof reviewRows>[number]

export function matches({ result }: ReviewRow, filter: ReviewFilter) {
  if (typeof result === 'number') return filter === '進行中' || filter === 'レビュー中'
  if ('failed' in result) return filter === '進行中' || filter === '失敗'
  if (filter === 'スキップ') return Boolean(result.skipped)
  if (filter === '完了') return !result.skipped && !result.open
  return (filter === '進行中' || filter === '未対応') && result.open > 0
}

export function modelName(catalog: AgentCatalog, run: ReviewSettings) {
  return (
    catalog.models.find((model) => model.provider === run.provider && model.modelId === run.modelId)
      ?.name ??
    (run.provider === 'meta' && run.modelId === 'muse-ember-1.1' ? 'Muse Ember 1.1' : run.modelId)
  )
}

export type ReviewDetailRead = {
  current: ReviewFinding[] | null | undefined
  error?: unknown
  refresh: () => Promise<unknown>
}
