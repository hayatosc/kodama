export const TASK_PROGRESS_STATUSES = ['in_progress', 'blocked', 'completed', 'archived'] as const
export type TaskProgressStatus = (typeof TASK_PROGRESS_STATUSES)[number]

export interface VisibleTask {
  slug: string
  title: string
  status: 'in_progress' | 'blocked'
  summary: string
}

const TASK_SLUG_PATTERN = /^[a-z0-9-]{1,64}$/
const MAX_TASK_TITLE = 128
const MAX_TASK_SUMMARY = 280
const MAX_TASK_BODY = 16_000
export const TASK_LIST_LIMIT = 20
export const TASK_ARCHIVE_DAYS = 30

export function isTaskSlug(slug: string): boolean {
  return TASK_SLUG_PATTERN.test(slug)
}

export interface TaskProgressWrite {
  agentId: string
  slug: string
  title: string
  status: TaskProgressStatus
  summary: string
  body: string
  revision?: number
}

export function checkedTaskProgress(write: TaskProgressWrite): TaskProgressWrite {
  if (!isTaskSlug(write.slug)) throw new TypeError(`Invalid task slug: ${write.slug}`)
  const title = write.title.trim()
  const summary = write.summary.trim()
  const body = write.body.trim()
  if (title.length === 0 || title.length > MAX_TASK_TITLE) {
    throw new TypeError(`A task title has 1–${MAX_TASK_TITLE} characters`)
  }
  if (summary.length === 0 || summary.length > MAX_TASK_SUMMARY) {
    throw new TypeError(`A task summary has 1–${MAX_TASK_SUMMARY} characters`)
  }
  if (body.length === 0 || body.length > MAX_TASK_BODY) {
    throw new TypeError(`A task body has 1–${MAX_TASK_BODY} characters`)
  }
  return { ...write, title, summary, body }
}
