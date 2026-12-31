import { activityOf, type ActivityItem } from '#entities/activity/index.js'
import { DEDICATED_IDENTITY, MAIN_IDENTITY } from '#entities/agent/index.js'
import type { ComboboxOption } from '#shared/ui/combobox/index.js'
import type { SidebarAgent } from '#widgets/agent-sidebar/index.js'
import type { AgentTool, ProfileAgent } from '#widgets/profile-panel/index.js'
import type {
  DeferredCallView,
  MemoryView,
  NotificationItem,
  ScheduledTaskView,
} from '@kodama/agents/protocol'

export const viewports = {
  desktop: { name: 'Desktop', styles: { width: '1440px', height: '900px' }, type: 'desktop' },
  tablet: { name: 'Tablet', styles: { width: '1100px', height: '820px' }, type: 'tablet' },
  phone: { name: 'Phone', styles: { width: '375px', height: '760px' }, type: 'mobile' },
} as const

export const now = new Date(2026, 10, 25, 9, 30)

const minutesAgo = (minutes: number) => now.getTime() - minutes * 60_000
const iso = (time: number) => new Date(time).toISOString()

export const ids = {
  kodama: '019abf00-0000-7000-8000-000000000001',
  research: '7f3a9c21-4d1e-7b8a-9c3f-2e6d8a1b5c07',
  scheduler: '019abf00-0000-7000-8000-000000000003',
  mailer: '019abf00-0000-7000-8000-000000000004',
  clipper: '019abf00-0000-7000-8000-000000000005',
  writer: '019abf00-0000-7000-8000-000000000006',
  memory: '019abf00-0000-7000-8000-00000000000a',
} as const

export const mainAgentId = ids.kodama

export const agents: SidebarAgent[] = [
  {
    agentId: ids.kodama,
    kind: 'working',
    displayName: 'Kodama',
    status: 'running',
    avatar: { ...MAIN_IDENTITY, pose: 'work' },
    latest: 'research と調査中',
    latestAt: iso(minutesAgo(1)),
    unread: 0,
  },
  {
    agentId: ids.research,
    kind: 'working',
    displayName: 'research',
    status: 'live',
    avatar: { color: 'violet', plumage: 'longTailedTit', accessory: 'mortarboard', pose: 'live' },
    latest: '論文3件の要約を返しました',
    latestAt: iso(minutesAgo(8)),
    unread: 2,
  },
  {
    agentId: ids.scheduler,
    kind: 'working',
    displayName: 'scheduler',
    status: 'queued',
    avatar: { color: 'teal', plumage: 'whitehead', accessory: 'none', pose: 'sleep' },
    latest: '次は 03:00 に起きます',
    latestAt: iso(minutesAgo(25)),
    unread: 0,
  },
  {
    agentId: ids.mailer,
    kind: 'working',
    displayName: 'mailer',
    status: 'error',
    avatar: { color: 'red', plumage: 'barnOwl', accessory: 'ribbon', pose: 'worried' },
    latest: '認証情報が見つかりません',
    latestAt: iso(minutesAgo(65)),
    unread: 0,
  },
  {
    agentId: ids.clipper,
    kind: 'working',
    displayName: 'clipper',
    status: 'live',
    avatar: { color: 'orange', plumage: 'chick', accessory: 'headphones', pose: 'idle' },
    latest: '記事を5件保存しました',
    latestAt: iso(new Date(2026, 10, 24, 20, 0).getTime()),
    unread: 0,
  },
  {
    agentId: ids.writer,
    kind: 'working',
    displayName: 'writer',
    status: 'paused',
    avatar: { color: 'pink', plumage: 'capped', accessory: 'beret', pose: 'paused' },
    latest: '一時停止中',
    latestAt: iso(new Date(2026, 10, 22, 12, 0).getTime()),
    unread: 0,
  },
  {
    agentId: ids.memory,
    kind: 'dedicated',
    displayName: 'メモ鳥',
    status: 'live',
    avatar: { ...DEDICATED_IDENTITY, pose: 'idle' },
    latest: '会話から覚えることを整理します',
    latestAt: iso(minutesAgo(180)),
    unread: 0,
  },
]

export const account = { name: 'hayatosc' }

export function profileOf(agent: SidebarAgent): ProfileAgent {
  return {
    displayName: agent.displayName,
    agentId: agent.agentId,
    status: agent.status,
    avatar: agent.avatar,
  }
}

export const notifications: NotificationItem[] = [
  notification(5, 'contact', 'succeeded', 'research から返信: 論文3件の要約', 8, null),
  notification(4, 'schedule', 'succeeded', '朝のまとめを送りました', 390, 1),
  notification(3, 'approval', 'failed', 'execute_code の承認が期限切れ', 410, 1),
  notification(2, 'outbox', 'succeeded', '週報を送信', 900, 1),
]

function notification(
  seq: number,
  source: NotificationItem['source'],
  outcome: NotificationItem['outcome'],
  summary: string,
  minutes: number,
  readAt: number | null,
): NotificationItem {
  const createdAt = minutesAgo(minutes)
  return {
    seq,
    source,
    sourceId: `${source}-${seq}`,
    outcome,
    summary,
    artifactIds: [],
    createdAt,
    expiresAt: createdAt + 30 * 86_400_000,
    readAt,
    referenceState: 'available',
  }
}

export const activity: ActivityItem[] = [
  {
    id: 'run',
    entryKey: 'e1',
    at: iso(minutesAgo(30)),
    source: 'task',
    summary: '発表資料の下調べ',
    detail: '公式の変更履歴と論文の内容を確認中',
    status: 'in_progress',
  },
  ...notifications
    .filter((notification) => notification.source !== 'approval')
    .map((notification) => activityOf(notification)),
]

export const tasks: ScheduledTaskView[] = [
  {
    taskId: 'task-morning',
    rule: { kind: 'cron', start: 0, expression: '0 9 * * *', timezone: 'Asia/Tokyo' },
    instruction: '朝のまとめを作って送る',
    category: 'schedule',
    sessionMode: 'new',
    state: 'active',
    nextDue: new Date(2026, 10, 26, 9, 0).getTime(),
    latest: { nominalAt: new Date(2026, 10, 25, 9, 0).getTime(), state: 'submitted' },
  },
  {
    taskId: 'task-followup',
    rule: { kind: 'once', start: new Date(2026, 10, 25, 15, 0).getTime() },
    instruction: 'research の追加調査を確認する',
    category: 'followup',
    sessionMode: 'resume',
    state: 'active',
    nextDue: new Date(2026, 10, 25, 15, 0).getTime(),
  },
  {
    taskId: 'task-weekly',
    rule: { kind: 'cron', start: 0, expression: '0 18 * * 5', timezone: 'Asia/Tokyo' },
    instruction: '週報をまとめる',
    category: 'schedule',
    sessionMode: 'new',
    state: 'paused',
  },
]

export const memories: MemoryView[] = [
  memory('m1', 'fact', '発表は 11/7（木）、持ち時間は 20 分。', 'extraction', 26),
  memory('m2', 'instruction', '要約は 3 行以内、出典の URL を必ず付ける。', 'remember', 28),
  memory('m3', 'event', '11/20 に research と論文の調べ方を決めた。', 'consolidation', 30),
]

function memory(
  memoryId: string,
  kind: MemoryView['kind'],
  content: string,
  origin: MemoryView['origin'],
  daysAgo: number,
): MemoryView {
  const at = now.getTime() - daysAgo * 86_400_000
  return {
    memoryId,
    kind,
    content,
    origin,
    sourceAgentId: ids.kodama,
    pinned: false,
    importance: 0.5,
    observedAt: at,
    createdAt: at,
  }
}

export const tools: AgentTool[] = [
  { name: 'web_search', description: 'Web を検索する', enabled: true, policy: 'allow' },
  { name: 'web_fetch', description: 'ページや PDF を読む', enabled: true, policy: 'allow' },
  {
    name: 'contact_agent',
    description: '他のエージェントに依頼する',
    enabled: true,
    policy: 'auto',
  },
  { name: 'execute_code', description: 'コードを隔離して実行する', enabled: true, policy: 'ask' },
  { name: 'schedule_task', description: '自分の作業を予約する', enabled: false, policy: 'allow' },
  {
    name: 'memory_search',
    description: '記憶を検索する（記憶の拡張）',
    enabled: true,
    policy: 'allow',
    locked: true,
  },
  {
    name: 'remember',
    description: '記憶を保存する（記憶の拡張）',
    enabled: true,
    policy: 'allow',
    locked: true,
  },
]

export const integrations: AgentTool[] = [
  { name: 'mcp_registration', description: 'チャットからの登録', enabled: true, policy: 'ask' },
  {
    name: 'mcp-server:github',
    description: 'GitHub',
    writeConfirmation: 'auto',
    enabled: true,
    policy: 'allow',
    external: true,
  },
  {
    name: 'mcp-server:notion',
    description: 'Notion',
    enabled: true,
    policy: 'allow',
    external: true,
  },
]

export const providers: ComboboxOption[] = [
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'google', label: 'Google' },
  { value: 'openrouter', label: 'OpenRouter' },
]
export const models: ComboboxOption[] = [
  ...['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'].map((value) => ({
    value,
    group: '最新',
  })),
  ...['claude-opus-4-5', 'claude-sonnet-4-5'].map((value) => ({ value, group: '以前のモデル' })),
]

export const pendingApproval: DeferredCallView = {
  approvalId: 'approval-1',
  toolName: 'execute_code',
  argumentsJson: JSON.stringify({ code: 'export default () => 45' }),
  reason: 'コードを実行する前に確認が必要です。',
  state: 'pending',
  createdAt: minutesAgo(2),
  expiresAt: minutesAgo(2) + 86_400_000,
}
