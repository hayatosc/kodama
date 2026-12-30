import { describe, expect, test } from 'vite-plus/test'
import {
  approvalFields,
  bulkApprovable,
  bulkDecision,
  creationProposal,
  formatArguments,
  formatDeadline,
  proposedAvatar,
  reasonParts,
} from './approval.js'
import type { DeferredCallView } from '@kodama/agents/protocol'

const shown = (toolName: string, input: unknown) =>
  approvalFields({ toolName, argumentsJson: JSON.stringify(input), reason: '' })

test('lists every argument of an external tool, in words where they are clear', () => {
  expect(
    shown('mcp_docs_update', {
      title: '一行目\n二行目',
      draft: false,
      tags: ['a', 'b'],
      mixed: ['a', 1],
      note: null,
      target: 'main',
      revision: 3,
    }),
  ).toEqual({
    fields: [
      { name: 'タイトル', value: '一行目\n二行目' },
      { name: 'draft', value: 'いいえ' },
      { name: 'tags', value: 'a\nb' },
      { name: 'mixed', value: 'a\n1' },
      { name: 'note', value: '（なし）' },
      { name: 'target', value: 'main' },
      { name: 'revision', value: '3' },
    ],
    refers: false,
  })
  for (const argumentsJson of ['not json', '[]', '"text"'])
    expect(approvalFields({ toolName: 'execute_code', argumentsJson, reason: '' }).fields).toEqual(
      [],
    )
})

test('writes nested arguments as lines, unless a text could pass for one', () => {
  const { fields } = shown('mcp_calendar_create', {
    subject: '打ち合わせ',
    start: { dateTime: '2027-01-05T10:00:00+05:45', timeZone: 'Asia/Tokyo' },
    attendees: [{ email: 'jo@a.co', optional: true }, { email: 'aki@a.co' }],
    reminders: [],
  })
  expect(fields).toEqual([
    { name: '件名', value: '打ち合わせ' },
    {
      name: '開始',
      value: '日時: 2027/1/5(火) 10:00（UTC+05:45）\nタイムゾーン: Asia/Tokyo',
    },
    {
      name: '参加者',
      value: '・メールアドレス: jo@a.co\n　optional: はい\n・メールアドレス: aki@a.co',
    },
    { name: 'reminders', value: '（なし）' },
  ])
  expect(shown('mcp_mail_send', { a: { text: 'x\nto: y' } }).fields[0]?.value).toBe(
    '{\n  "text": "x\\nto: y"\n}',
  )
  expect(shown('mcp_mail_send', { to: 'a', recipients: ['b'] }).fields).toEqual([
    { name: 'to', value: 'a' },
    { name: 'recipients', value: 'b' },
  ])
})

test('separates the sentences that change from the statement', () => {
  const reason = 'こんだて の設定を更新（指示文）: 短くします。\n追加：短く。\n削除：長く。'
  expect(reasonParts({ toolName: 'update_agent_config', reason })).toEqual({
    statement: 'こんだて の設定を更新（指示文）: 短くします。',
    changes: [
      { label: '追加', text: '短く。' },
      { label: '削除', text: '長く。' },
    ],
  })
  expect(reasonParts({ toolName: 'create_agent', reason })).toEqual({
    statement: reason,
    changes: [],
  })
  expect(reasonParts({ toolName: 'update_agent_config', reason: '一行目\n二行目' })).toEqual({
    statement: '一行目\n二行目',
    changes: [],
  })
})

test('writes reading limits in words and hides positions in a list', () => {
  expect(shown('read_agent_transcript', { target: '0192ab', mode: 'recent', limit: 50 })).toEqual({
    fields: [
      { name: '読み方', value: '最近の会話' },
      { name: '読み取る件数', value: '50' },
    ],
    refers: true,
  })
  expect(shown('list_scheduled_tasks', { filter: 'paused', cursor: 'abc' })).toEqual({
    fields: [{ name: '状態', value: '停止中' }],
    refers: true,
  })
  expect(shown('list_artifacts', { cursor: 'abc' })).toEqual({ fields: [], refers: true })
})

test('does not repeat a reason that the card already gives', () => {
  const argumentsJson = JSON.stringify({ displayName: 'ばんごはん', reason: '呼びやすくします。' })
  const call = { toolName: 'update_agent_config', argumentsJson }
  expect(
    approvalFields({ ...call, reason: 'こんだて の設定を更新: 呼びやすくします。' }).fields,
  ).toEqual([{ name: '新しい名前', value: 'ばんごはん' }])
  expect(approvalFields({ ...call, reason: '確認が必要です。' }).fields).toHaveLength(2)
})

test('writes a built-in tool in words, without internal references', () => {
  expect(
    shown('update_agent_config', {
      target: '0192ab',
      expectedVersion: 4,
      reason: '調査に使う',
      tools: ['web_search', 'execute_code'],
      toolPolicy: { web_fetch: 'allow', execute_code: 'ask' },
    }),
  ).toEqual({
    fields: [
      { name: '理由', value: '調査に使う' },
      { name: '使えるツール', value: 'ウェブ検索\nコードの実行' },
      {
        name: 'ツールごとの確認',
        value: 'ウェブページの取得: 確認なしで実行\nコードの実行: 毎回確認',
      },
    ],
    refers: true,
  })
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const when = (schedule: unknown) =>
    shown('schedule_task', { schedule }).fields.find(({ name }) => name === '日時')?.value
  expect(when({ kind: 'cron', expression: '0 9 * * 1-5', timezone })).toBe('平日 09:00')
  expect(when({ kind: 'once', delay_seconds: 3600 })).toBe('1時間後に1回')
  expect(when({ kind: 'interval', every_seconds: 1800 })).toBe('30分ごと')
  expect(when({ kind: 'interval', every_seconds: 60, extra: 1 })).toContain('extra: 1')
})

test('never shows two different external tools, or the task being written, as the same text', () => {
  const [first, second] = ['a', 'b'].map((c) => `mcp_${c.repeat(20)}_${c.repeat(20)}`)
  const input = { tools: [first, second], toolPolicy: { [String(second)]: 'allow' } }
  const names = (map?: Parameters<typeof approvalFields>[1]) =>
    approvalFields(
      { toolName: 'update_agent_config', reason: '', argumentsJson: JSON.stringify(input) },
      map,
    ).fields
  expect(names({ [String(first)]: { serverName: 'GitHub', remoteName: 'merge' } })).toEqual([
    { name: '使えるツール', value: `GitHub / merge\nMCP ツール（${second}）` },
    { name: 'ツールごとの確認', value: `MCP ツール（${second}）: 確認なしで実行` },
  ])
  const twin = { serverName: 'GitHub', remoteName: 'merge' }
  expect(names({ [String(first)]: twin, [String(second)]: twin })[0]?.value).toBe(
    `GitHub / merge（${first}）\nGitHub / merge（${second}）`,
  )
  const forged = {
    serverName: 'Git\u202eHub',
    remoteName: 'read\nコードの実行: 毎回確認',
  }
  expect(names({ [String(first)]: forged })[0]?.value.split('\n')).toEqual([
    'Git Hub / read コードの実行: 毎回確認',
    `MCP ツール（${second}）`,
  ])
  expect(shown('task_write', { slug: 'release-plan', revision: 2, title: '準備' }).fields).toEqual([
    { name: '作業の識別名', value: 'release-plan' },
    { name: 'タイトル', value: '準備' },
  ])
})

test('keeps built-in arguments it has no words for', () => {
  expect(shown('remember', { content: '本文', later: { a: 1 } }).fields).toEqual([
    { name: '内容', value: '本文' },
    { name: 'later', value: 'a: 1' },
  ])
  expect(shown('manage_agent_schedule', { operation: 'explode' }).fields).toEqual([
    { name: '操作', value: 'explode' },
  ])
})

test('groups only pending calls that need no individual choice', () => {
  const call = (approvalId: string, change: Partial<DeferredCallView> = {}): DeferredCallView => ({
    approvalId,
    toolName: 'execute_code',
    argumentsJson: '{}',
    reason: '',
    state: 'pending',
    createdAt: 0,
    expiresAt: 1,
    ...change,
  })
  const plain = [call('a'), call('b')]
  const choosing = call('c', { prompt: { kind: 'question', question: '?', choices: [] } })
  const creating = call('d', {
    toolName: 'create_agent',
    argumentsJson: '{"avatar":{"color":"red"}}',
  })
  expect(bulkApprovable([...plain, choosing, creating, call('e', { state: 'denied' })])).toEqual([
    ...plain,
    creating,
  ])
  const proposed = bulkDecision(creating, 'approve')
  expect(proposed).toMatchObject({ agentPermissions: 'standard', agentAvatar: { color: 'red' } })
  expect(
    bulkDecision(creating, 'approve', { permissions: 'web', avatar: { color: 'blue' } }),
  ).toEqual({
    ...proposed,
    agentPermissions: 'web',
    agentAvatar: { ...proposed.agentAvatar, color: 'blue' },
  })
  expect(bulkDecision(creating, 'deny')).toEqual({ approvalId: 'd', decision: 'deny' })
  expect(bulkApprovable([call('a'), call('d', { toolName: 'delete_agent' })])).toEqual([])
  const choices = [{ label: '短く', detail: '3行以内で答えます。' }]
  const adding = call('f', { prompt: { kind: 'instructions', question: '?', choices } })
  const picking = call('g', {
    prompt: { kind: 'instructions', question: '?', choices: [...choices, ...choices] },
  })
  expect(bulkApprovable([call('a'), adding, picking])).toEqual([call('a'), adding])
  expect(bulkDecision(adding, 'approve')).toEqual({
    approvalId: 'f',
    decision: 'approve',
    selected: [0],
  })
  expect(bulkDecision(adding, 'deny')).toEqual({ approvalId: 'f', decision: 'deny' })
  expect(bulkDecision(call('a'), 'approve')).toEqual({ approvalId: 'a', decision: 'approve' })
})

test('uses only a recognized creation preset, defaulting legacy proposals to standard', () => {
  expect(creationProposal('{"permissions":"web"}').permissions).toBe('web')
  expect(creationProposal('{"permissions":"ask"}').permissions).toBe('ask')
  expect(creationProposal('{"extraTools":["contact_agent"]}').permissions).toBe('standard')
  expect(creationProposal('{"permissions":"allow"}').permissions).toBe('standard')
  expect(creationProposal('not json').permissions).toBe('standard')
})

test('only summarizes creation requests whose fields the approval card understands', () => {
  const proposal = {
    displayName: '調査係',
    systemPrompt: '資料を集める',
    avatar: { accessory: 'beret' },
    permissions: 'ask',
  }
  expect(creationProposal(JSON.stringify(proposal))).toEqual({
    preview: proposal,
    permissions: 'ask',
  })
  for (const fields of [
    { extraTools: ['contact_agent'] },
    { model: { id: 42 } },
    { avatar: { accessory: 'crown' } },
    { newSetting: true },
  ]) {
    expect(creationProposal(JSON.stringify({ ...proposal, ...fields }))).toEqual({
      permissions: 'ask',
    })
  }
})

test('reads the proposed avatar, ignoring one it does not recognize', () => {
  expect(proposedAvatar('{"avatar":{"accessory":"beret"}}')).toEqual({ accessory: 'beret' })
  expect(proposedAvatar('{"avatar":{"accessory":"crown"}}')).toEqual({})
  expect(proposedAvatar('{"displayName":"a"}')).toEqual({})
  expect(proposedAvatar('not json')).toEqual({})
})

describe('formatArguments', () => {
  test('indents JSON and leaves anything else as it is', () => {
    expect(formatArguments('{"code":"print(1)"}')).toBe('{\n  "code": "print(1)"\n}')
    expect(formatArguments('not json')).toBe('not json')
  })
})

describe('formatDeadline', () => {
  test('writes the date and the time', () => {
    expect(formatDeadline(new Date(2026, 10, 26, 9, 5).getTime())).toBe('11/26 09:05')
  })
})

test('names the arguments of a question, a count of days and a new workspace in Japanese', () => {
  expect(
    shown('send_outbox', {
      summary: 'どちらにしますか',
      choices: [
        { label: 'A案', detail: '早い' },
        { label: 'B案', detail: '安い' },
      ],
      pickOne: true,
    }).fields,
  ).toEqual([
    { name: '要約', value: 'どちらにしますか' },
    { name: '選択肢', value: 'A案: 早い\nB案: 安い' },
    { name: '選び方', value: 'どれか1つ' },
  ])
  expect(shown('current_time', { count: { to: '2027-03-31' } }).fields).toEqual([
    { name: '日数を数える期間', value: '今日〜2027-03-31' },
  ])
  expect(shown('discover_workspaces', { waiting: true }).fields).toEqual([
    { name: '新着か返信中のものだけ', value: 'はい' },
  ])
  const proposal = shown('propose_handoff', {
    requestText: '旅行の相談',
    newWorkspaceName: '社員旅行',
    newWorkspaceMembers: '企画, 批評',
  })
  expect(proposal.fields.map(({ name }) => name)).toEqual([
    '依頼内容',
    '新しいワークスペースの名前',
    '新しいワークスペースのメンバー',
  ])
  expect(shown('confirm_handoff', { handoffKey: 'k1' })).toEqual({ fields: [], refers: true })
})
