import { render } from 'svelte/server'
import { afterEach, expect, test, vi } from 'vite-plus/test'
import {
  assistantEntry,
  assistantMessage,
  block,
  event,
  toolResultEntry,
  userEntry,
} from '#testing/events.js'
import { applyEvent, emptyLive, type AgentLive } from '../model/transcript.js'
import Transcript from './Transcript.svelte'

afterEach(() => vi.useRealTimers())

function showTool(name: string, result: string, isError = false) {
  const live = applyEvent(
    emptyLive(),
    event.snapshot([
      assistantEntry(1, [block.toolCall('t1', name, {})]),
      toolResultEntry(2, 't1', name, result, { isError }),
    ]),
    1000,
  )
  return render(Transcript, { props: { live, agents: [] } }).body
}

test('acknowledges a memory request without implying it has been saved', () => {
  const jobId = 'a'.repeat(64)
  const result = JSON.stringify({ status: 'accepted', jobId })
  const html = showTool('remember', result)
  expect(html).toContain('記憶の保存依頼を受け付けました')
  expect(html).not.toContain(jobId)
  expect(showTool('execute_code', result)).toContain(jobId)
})

test('describes approvals and creation without showing internal identifiers', () => {
  const deferred = showTool(
    'create_agent',
    JSON.stringify({
      status: 'deferred',
      toolName: 'create_agent',
      approvalId: 'internal-approval',
    }),
  )
  expect(deferred).toContain('承認を依頼しました')
  expect(deferred).not.toContain('internal-approval')
  const created = showTool(
    'create_agent',
    JSON.stringify({ status: 'active', displayName: 'Orbit', agentId: 'internal-agent' }),
  )
  expect(created).toContain('「Orbit」を作成しました')
  expect(created).not.toContain('internal-agent')
})

test('explains tool errors using the same messages as the settings panel', () => {
  const html = showTool('mcp_registration', 'mcp_auth_required', true)
  expect(html).toContain('認証が必要です。')
  expect(html).not.toContain('mcp_auth_required')
  expect(showTool('web_fetch', 'timeout', true)).toContain('処理がタイムアウトしました')
})

test('shows peer replies and their truncation state without the delivery receipt', () => {
  const receipt = {
    status: 'answered',
    requestId: 'internal-request',
    contactId: 'internal-contact',
    result: { outcome: 'succeeded', text: '検証が完了しました。', truncated: true },
  }
  for (const name of ['contact_agent', 'contact_result']) {
    const html = showTool(name, JSON.stringify(receipt))
    expect(html).toContain(receipt.result.text)
    expect(html).toContain('返信の一部を省略しました')
    expect(html).not.toContain(receipt.requestId)
    expect(html).not.toContain(receipt.contactId)
  }
  expect(
    showTool('contact_agent', JSON.stringify({ status: 'answered', answer: '旧形式の返信' })),
  ).toContain('旧形式の返信')
  expect(showTool('execute_code', JSON.stringify(receipt))).toContain(receipt.contactId)
})

test('shows contact status without exposing internal error codes or expired replies', () => {
  expect(showTool('contact_status', '{"status":"pending","contactId":"private-id"}')).toContain(
    '返信待ち',
  )
  const failed = showTool(
    'contact_result',
    '{"status":"unanswered","result":{"text":"target_removed"}}',
  )
  expect(failed).toContain('返信なし')
  expect(failed).not.toContain('target_removed')
  const expired = showTool(
    'contact_result',
    '{"status":"answered","expired":true,"answer":"old-text"}',
  )
  expect(expired).toContain('期限切れ')
  expect(expired).not.toContain('old-text')
  expect(showTool('contact_status', '{"status":"not_found"}')).toContain('依頼が見つかりません')
})

test('returning to a running conversation renders time since tool_execution_start', () => {
  vi.useFakeTimers()
  vi.setSystemTime(1000)
  const running = [
    event.runStart(1),
    event.messageEnd(assistantEntry(2, [block.toolCall('t1', 'web_fetch', {})])),
    event.toolStart('t1', 'web_fetch', {}),
  ].reduce((live, item) => applyEvent(live, item, Date.now()), emptyLive())
  const show = (live: AgentLive) => render(Transcript, { props: { live, agents: [] } }).body
  expect(show(running)).toContain('0s')
  expect(show(emptyLive())).not.toContain('web_fetch')
  vi.setSystemTime(14_000)
  expect(show(running)).toContain('13s')
})

test('a running turn with nothing on screen yet shows a thinking cue', () => {
  const waiting = [event.snapshot([userEntry(1, 'hello')]), event.runStart(1)].reduce(
    (live, item) => applyEvent(live, item, 1000),
    emptyLive(),
  )
  const html = render(Transcript, { props: { live: waiting, agents: [] } }).body
  expect(html).toContain('考えています')
  expect(html).toContain('data-role="thinking"')
})

test('a streaming reply replaces the thinking cue', () => {
  const streaming = applyEvent(
    emptyLive(),
    event.snapshot([userEntry(1, 'hello')], {
      running: true,
      partial: assistantMessage([block.text('途中')]),
    }),
    1000,
  )
  const html = render(Transcript, { props: { live: streaming, agents: [] } }).body
  expect(html).not.toContain('考えています')
  expect(html).toContain('data-streaming')
})

test('an optimistic send is not a committed user pill', () => {
  const html = render(Transcript, {
    props: {
      live: applyEvent(emptyLive(), event.snapshot([]), 1000),
      agents: [],
      optimistic: [{ requestId: '1', text: 'すぐ届く', phase: 'sending' }],
    },
  }).body
  expect(html).toContain('data-role="outgoing"')
  expect(html).toContain('data-delivery="sending"')
  expect(html).toContain('すぐ届く')
  expect(html).toContain('送信中')
  expect(html).not.toContain('data-role="user"')
})

test('offers to expand a long pasted message before scripts run', () => {
  const show = (lines: number) => {
    const text = Array.from({ length: lines }, (_, row) => `${row + 1}行目`).join('\n')
    const live = applyEvent(emptyLive(), event.snapshot([userEntry(1, text)]), 1000)
    return render(Transcript, { props: { live, agents: [] } }).body
  }
  expect(show(13)).toContain('全文を表示')
  expect(show(12)).not.toContain('全文を表示')
})
