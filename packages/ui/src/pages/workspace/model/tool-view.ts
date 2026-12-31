import { ACTIVITY_STATUS_WORDS } from '#entities/activity/index.js'
import { formatToolDisplayName, mcpFailureWords } from '#shared/lib/mcp.js'
import { preview } from '#shared/lib/preview.js'
import { isRecord } from '#shared/lib/record.js'
import { resolveTarget, writtenName } from './agent-reference.js'
import { builtinResult, webFailure } from './builtin-result.js'
import { changedTime, scheduleResult } from './schedule-view.js'
import { resultObject, toolSubject, type AgentLive, type TurnItem } from './transcript.js'
import type { AgentSummary } from '@kodama/agents/protocol'

type Agent = Pick<AgentSummary, 'agentId' | 'displayName'>
type Tool = Pick<Extract<TurnItem, { kind: 'tool' }>, 'name' | 'args'>
type Fields = Record<string, unknown>

function contactAnswer(result: Fields, fallback: string): string {
  if (result.status === 'answered' && result.expired !== true) {
    const reply = isRecord(result.result) ? result.result : undefined
    const answer = reply?.text ?? result.answer
    if (typeof answer === 'string' && answer.length > 0)
      return reply?.truncated === true || result.truncated === true
        ? `${answer}\n\n（返信の一部を省略しました）`
        : answer
  }
  return contactStatusText(result) ?? fallback
}

function contactStatusText(receipt: Record<string, unknown>): string | undefined {
  if (receipt.expired === true) return '期限切れ'
  switch (receipt.status) {
    case 'approval_requested':
      return '依頼先のチャットで承認を確認してください'
    case 'deferred':
      return '承認待ち'
    case 'answered':
      return '返信あり'
    case 'pending':
      return '返信待ち'
    case 'unanswered':
      return '返信なし'
    case 'cancelled':
      return '取り消し'
    case 'expired':
      return '期限切れ'
    case 'not_found':
      return '依頼が見つかりません'
    case 'failed':
      return '連絡失敗'
    default:
      return undefined
  }
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function taskText(status: unknown, title: string, summary?: unknown): string {
  const state =
    status === 'in_progress' || status === 'blocked' || status === 'completed'
      ? ACTIVITY_STATUS_WORDS[status]
      : ''
  return [[state, title].filter(Boolean).join(' · '), asText(summary)].filter(Boolean).join('\n')
}

function taskResult(tool: Tool, text: string, result: Fields | undefined): string {
  if (tool.name === 'task_write') {
    if (result?.status === 'applied')
      return (
        taskText(tool.args.status, asText(tool.args.title), tool.args.summary) ||
        '進捗を更新しました'
      )
    if (result?.status === 'conflict' || result?.status === 'stale')
      return '作業の状態が変わったため、進捗を更新できませんでした'
    return '進捗の更新を確認できませんでした'
  }
  if (result)
    return (
      taskText(result.status, asText(result.title), result.summary) || '進捗の詳細を表示できません'
    )
  if (/^No task checkpoint(?:s| named [a-z0-9-]+)\.$/u.test(text.trim()))
    return '記録された作業はありません'
  const tasks = Array.from(
    text.matchAll(/^- \[(in_progress|blocked|completed)\] [a-z0-9-]+ \(rev \d+\): (.+)$/gmu),
    ([, status, title]) => taskText(status, title ?? ''),
  )
  if (tasks.length === 0) return '進捗の詳細を表示できません'
  if (text.includes('[Continue with cursor=')) tasks.push('ほかにも作業があります')
  return tasks.join('\n')
}

function listText(result: Fields | undefined, agents: readonly Agent[]): string {
  if (!result) return '一覧を表示できません'
  if (Array.isArray(result.agents)) {
    const names = result.agents
      .filter(isRecord)
      .map((agent) =>
        [asText(agent.displayName), asText(agent.description)].filter(Boolean).join(' · '),
      )
      .filter(Boolean)
    if (result.nextCursor) names.push('次のページがあります')
    return names.join('\n') || '該当するエージェントはいません'
  }
  if (Array.isArray(result.contacts)) {
    const rows = result.contacts.filter(isRecord).map((receipt) => {
      const name =
        resolveTarget(agents, asText(receipt.agentId))?.displayName ?? '不明なエージェント'
      return [name, contactStatusText(receipt)].filter(Boolean).join(' · ')
    })
    if (result.nextCursor) rows.push('次のページがあります')
    return rows.join('\n') || '依頼はありません'
  }
  return '一覧を表示できません'
}

const scheduleTools = new Set([
  'schedule_task',
  'list_scheduled_tasks',
  'cancel_scheduled_task',
  'update_scheduled_task',
])

const idOnlyTools = new Set([
  'read_artifact',
  'delete_artifact',
  'approval_status',
  'memory_job_status',
  'workspace_overview',
  'workspace_status',
])

const handoffTools = new Set(['propose_handoff', 'confirm_handoff', 'list_handoffs'])

const agentTools = new Set([
  'contact_agent',
  'inspect_agent',
  'read_agent_transcript',
  'update_agent_config',
  'write_agent_skill',
  'manage_agent_schedule',
  'delete_agent',
])

function withChanges(text: string, receipt: Fields): string {
  return [text, asText(receipt.changes)].filter(Boolean).join('\n')
}

function fleetResult(name: string, receipt: Fields): string {
  switch (name) {
    case 'inspect_agent': {
      const tools = Array.isArray(receipt.tools)
        ? receipt.tools
            .map(asText)
            .filter(Boolean)
            .map((id) => formatToolDisplayName(id))
        : []
      const skills = Array.isArray(receipt.skills)
        ? receipt.skills
            .filter(isRecord)
            .map((skill) => asText(skill.name))
            .filter(Boolean)
        : []
      return (
        [
          asText(receipt.displayName),
          asText(receipt.description),
          tools.length && `できること　${tools.join('、')}`,
          skills.length && `スキル　${skills.join('、')}`,
        ]
          .filter(Boolean)
          .join('\n') || 'エージェントの情報を表示できません'
      )
    }
    case 'read_agent_transcript': {
      const messages = receipt.entries ?? receipt.hits
      if (!Array.isArray(messages)) return '会話を表示できません'
      return (
        messages
          .filter(isRecord)
          .map((row) => asText(row.text))
          .filter(Boolean)
          .join('\n\n') || '該当する会話はありません'
      )
    }
    case 'write_agent_skill':
      return isRecord(receipt.outcome) && receipt.outcome.status === 'applied'
        ? `「${asText(receipt.skill)}」を保存しました`
        : 'スキルの保存を確認できませんでした'
    case 'manage_agent_schedule':
      return scheduleResult(isRecord(receipt.result) ? receipt.result : undefined)
    case 'delete_agent':
      return receipt.status === 'deleted'
        ? `「${asText(receipt.displayName)}」を削除しました`
        : '削除を確認できませんでした'
    default:
      if (
        receipt.status === 'applied' ||
        receipt.status === 'already_applied' ||
        (typeof receipt.version === 'number' &&
          isRecord(receipt.apply) &&
          receipt.apply.appliedVersion === receipt.version)
      )
        return withChanges('設定を反映しました', receipt)
      return receipt.status === 'saved' || typeof receipt.version === 'number'
        ? withChanges('設定を保存しました', receipt)
        : '設定の反映を確認できませんでした'
  }
}

function fields(args: Fields, keys: string[]): Fields {
  return Object.fromEntries(Object.entries(args).filter(([key]) => keys.includes(key)))
}

function describe(tool: Tool, text: string, agents: readonly Agent[]) {
  const { name, args } = tool
  const receipt = resultObject(text)
  const subject = toolSubject(name, args)
  if (
    receipt?.status === 'deferred' &&
    receipt.toolName === name &&
    typeof receipt.approvalId === 'string'
  )
    return { args: {}, summary: subject, result: '承認を依頼しました' }
  if (scheduleTools.has(name)) {
    const summary =
      subject ||
      preview(asText(receipt?.title) || asText(receipt?.instruction)) ||
      preview(isRecord(receipt?.cancelled) ? asText(receipt.cancelled.title) : '') ||
      changedTime(receipt)
    return { args: {}, summary, result: scheduleResult(receipt) }
  }
  if (name === 'task_read' || name === 'task_write')
    return {
      args: {},
      summary: subject || preview(asText(receipt?.title)),
      result: taskResult(tool, text, receipt),
    }
  if (name === 'discover_agents' || name === 'list_contacts')
    return {
      args: fields(args, ['query', 'label']),
      summary: subject || preview(asText(args.label)),
      result: listText(receipt, agents),
    }
  if (name === 'contact_status' || name === 'contact_result')
    return {
      args: {},
      summary: resolveTarget(agents, asText(receipt?.agentId))?.displayName ?? '',
      result: receipt ? contactAnswer(receipt, '依頼の状況を確認できません') : text,
    }
  if (agentTools.has(name)) {
    const ref = asText(receipt?.agentId) || asText(args.target)
    const target = resolveTarget(agents, ref)?.displayName ?? asText(receipt?.displayName)
    const label = target || writtenName(asText(args.target)) || '不明なエージェント'
    const contact = name === 'contact_agent'
    return {
      args: {
        target: label,
        ...fields(args, [
          'message',
          'query',
          'reason',
          'name',
          'description',
          'operation',
          'instruction',
        ]),
      },
      summary: [label, contact && receipt && contactStatusText(receipt)]
        .filter(Boolean)
        .join(' · '),
      result: !receipt
        ? text
        : contact
          ? contactAnswer(receipt, '依頼の状況を確認できません')
          : fleetResult(name, receipt),
    }
  }
  if (name === 'create_agent') {
    const title = asText(receipt?.displayName) || asText(args.displayName)
    return {
      args: fields(args, [
        'displayName',
        'systemPrompt',
        'model',
        'permissions',
        'extraTools',
        'reservations',
      ]),
      summary: title,
      result:
        receipt?.status === 'active' && title
          ? [`「${title}」を作成しました`, ...reservedLines(receipt.reservations)].join('\n')
          : '作成状況を確認できませんでした',
    }
  }
  if (name === 'discover_workspaces')
    return {
      args: fields(args, ['query']),
      summary: preview(asText(args.query)),
      result: builtinResult(name, text) ?? text,
    }
  if (handoffTools.has(name))
    return { args: {}, summary: '', result: '内容はカードで確認できます。' }
  if (name === 'remember' && receipt?.status === 'accepted' && typeof receipt.jobId === 'string') {
    const acknowledgement = '記憶の保存依頼を受け付けました'
    return { args, summary: acknowledgement, result: acknowledgement }
  }
  const [now = '', ...lines] = text.split('\n')
  if (name === 'current_time' && Number.isFinite(Date.parse(now))) {
    const time = new Date(now)
    const days = lines
      .filter((line) => !line.startsWith('Last month '))
      .map((line) => weekdayWords(line))
    return {
      args,
      summary: days[0] ?? time.toLocaleTimeString('ja-JP'),
      result: [
        time.toLocaleString('ja-JP', { dateStyle: 'long', timeStyle: 'long' }),
        ...days,
      ].join('\n'),
    }
  }
  return {
    args: idOnlyTools.has(name) ? {} : args,
    summary:
      subject ||
      preview(asText(args.query ?? args.title ?? args.instruction ?? args.filename)) ||
      (name.startsWith('workspace_') ? preview(asText(receipt?.name)) : '') ||
      (name === 'delete_artifact' ? preview(asText(receipt?.filename)) : ''),
    result: builtinResult(name, text) ?? text,
  }
}

/** Writes a line such as `2027-03-15: Monday` the way the owner writes dates. */
function weekdayWords(line: string): string {
  const counted =
    /^([\d-]{10}) to ([\d-]{10}): (\d+) days, (\d+) weekdays(?:, (\d+) weekdays without holidays in Japan(?:, (\d+) for)?)?/.exec(
      line,
    )
  if (counted) {
    const [, from = '', to = '', days, weekdays, working, open] = counted
    const rest =
      (working === undefined ? '' : `、祝日を除くと${working}日`) +
      (open === undefined ? '' : `、年末年始も除くと${open}日`)
    return `${dateWords(from, 'long')}〜${dateWords(to, 'long')}：${days}日間（平日${weekdays}日${rest}）`
  }
  const [, date, holiday] =
    /^(\d{4}-\d{2}-\d{2}): \w+day(?: \(holiday in Japan: (.+)\))?$/.exec(line) ?? []
  if (date === undefined) return line.replace(/: not a date$/, ': 存在しない日付')
  return `${dateWords(date, 'full')}${holiday ? `（${holiday}）` : ''}`
}

const dateWords = (date: string, dateStyle: 'full' | 'long') =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('ja-JP', { dateStyle, timeZone: 'UTC' })

function failureWords(name: string, result: string): string {
  const reason = result.replace(/^<harness>\s*\[\w+\] ([\s\S]*?)\s*<\/harness>$/, '$1')
  const known = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?=:|$)/.exec(reason)?.[0]
  if (known === 'file_does_not_open')
    return '作成したファイルが正しく開けない状態だったため、保存しませんでした。'
  if (known === 'wrong_weekday') return '日付と曜日が合っていなかったため、保存しませんでした。'
  if (known === 'failed_value') return '計算に失敗した値が入っていたため、保存しませんでした。'
  if (known === 'csv_leading_zero')
    return 'Excelで開くと番号の先頭の0が消える書き方だったため、保存しませんでした。'
  if (name === 'execute_code' && (!known || known === 'code_build_failed'))
    return 'コードにエラーがあり、最後まで実行できませんでした。'
  return mcpFailureWords(reason)
}

export function toolView(
  tool: Tool,
  progress: AgentLive['tools'][string] | undefined,
  running: boolean,
  agents: readonly Agent[],
) {
  const refused = progress?.state === 'done' ? webFailure(tool.name, progress.result) : undefined
  const { args, summary, result } = describe(
    tool,
    progress?.state === 'done' ? progress.result : '',
    agents,
  )
  const common = { args, summary, durationMs: progress?.durationMs ?? 0 }
  if (refused) return { ...common, state: 'error' as const, error: refused }
  if (progress?.state === 'done') return { ...common, state: 'done' as const, result }
  if (!progress || progress.state === 'error' || !running)
    return {
      ...common,
      state: 'error' as const,
      error: progress?.result ? failureWords(tool.name, progress.result) : '結果がありません',
    }
  return { ...common, state: progress.state, startedAt: progress.startedAt }
}

function reservedLines(value: unknown): string[] {
  const reservations = Array.isArray(value) ? value.filter(isRecord) : []
  return reservations.map((reservation) => {
    const state = reservation.status === 'failed' ? '予約できませんでした' : '予約済み'
    return `${state} · ${asText(reservation.instruction)}`
  })
}
