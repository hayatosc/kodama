import { describe, expect, it } from 'vite-plus/test'
import {
  formatFailureCause,
  formatFailureReason,
  isCredentialFailure,
  isModelFailure,
  isRefused,
  isServiceRefusal,
  reasonOf,
} from './failure.js'

describe('isServiceRefusal', () => {
  it('treats validation and coded refusals as decided', () => {
    expect(isServiceRefusal(new TypeError('displayName cannot be blank'))).toBe(true)
    expect(isServiceRefusal(new Error('version_conflict: agent a is no longer at version 3'))).toBe(
      true,
    )
    expect(isServiceRefusal(new Error('credential_changed'))).toBe(true)
    expect(isServiceRefusal(new Error('mcp_auth_binding_changed'))).toBe(true)
  })

  it('treats transport and storage failures as unknown outcomes', () => {
    expect(isServiceRefusal(new Error('Network connection lost.'))).toBe(false)
    expect(isServiceRefusal(new Error('D1_ERROR: database is locked'))).toBe(false)
    expect(isServiceRefusal(new Error('mcp_outcome_unknown'))).toBe(false)
    expect(isServiceRefusal(new Error('mcp_auth_outcome_unknown'))).toBe(false)
    expect(isServiceRefusal('boom')).toBe(false)
  })
})

describe('isRefused', () => {
  it('reads only a client error status as a refusal', () => {
    expect(isRefused({ status: 400, body: { message: 'x' } })).toBe(true)
    expect(isRefused({ status: 502, body: { message: 'x' } })).toBe(false)
    expect(isRefused(new TypeError('Failed to fetch'))).toBe(false)
  })
})

describe('reasonOf', () => {
  it("reads a remote command's HttpError by its body, not as JSON", () => {
    const thrown = {
      status: 409,
      body: { message: 'No active credential' },
      toString: () => '{"message":"No active credential"}',
    }
    expect(reasonOf(thrown)).toBe('No active credential')
  })

  it("reads a query's error body and a plain Error", () => {
    expect(reasonOf({ message: 'Agent not found' })).toBe('Agent not found')
    expect(reasonOf({ status: 400, message: 'database unavailable' })).toBe('database unavailable')
    expect(reasonOf(new Error('offline'))).toBe('offline')
    expect(reasonOf('boom')).toBe('boom')
  })
})

describe('formatFailureReason', () => {
  it('turns provider failures into guidance without showing the response body', () => {
    expect(formatFailureReason('OpenAI API error (401): {"code":"invalid_api_key"}')).toBe(
      'プロバイダーの認証に失敗しました。設定の「認証情報」を確認してください。',
    )
    expect(formatFailureReason('API error (403): forbidden')).toContain('権限')
    expect(formatFailureReason('API error (429): backoff')).toContain('利用上限')
    expect(formatFailureReason('API error (502): gateway')).toContain('応答できませんでした')
  })

  it('explains a refusal that waiting cannot resolve', () => {
    const agentId = '019abf00-0000-7000-8000-000000000001'
    expect(
      formatFailureReason(
        new Error(`lifecycle_conflict: cannot delete ${agentId}: it is the last working agent`),
      ),
    ).toContain('最後のエージェントは削除できません')
    for (const reason of [
      `lifecycle_conflict: cannot pause ${agentId} while it is archived`,
      `agent_unavailable: ${agentId} is paused`,
      'approval_not_found',
      'approval_not_pending:expired',
      'credential_conflict',
      'search_model_unknown',
      'tool_disabled',
      'schedule_owner_required: autonomous updates only allow kind once',
      'schedule_empty: no occurrence within bounds',
      'artifact_unavailable',
      "tool execute_code is denied by the agent's tool policy",
      "remember is disabled by the agent's memory policy",
    ]) {
      expect(formatFailureReason(new Error(reason))).not.toContain('時間をおいて')
    }
  })

  it('translates known internal error codes and hides unknown raw codes', () => {
    expect(formatFailureReason(new Error('agent_not_found'))).toBe('エージェントが見つかりません。')
    expect(formatFailureReason({ status: 400, body: { message: 'invalid_request' } })).toBe(
      '入力内容を確認してやり直してください。',
    )
    expect(formatFailureReason(new Error('credential_unavailable: operation failed'))).toBe(
      '認証情報を利用できませんでした。',
    )
    expect(formatFailureReason(new Error('lifecycle_error'))).toBe(
      '時間をおいてもう一度お試しください。',
    )
    expect(formatFailureReason(new Error('The agents Worker is not reachable'))).toBe(
      'サービスに接続できませんでした。時間をおいてやり直してください。',
    )
    expect(formatFailureReason(new Error('Unknown server: writer'))).toBe(
      'MCP サーバーが見つかりません。',
    )
    expect(
      formatFailureReason(new Error('Unknown agent: 019abf00-0000-7000-8000-000000000001')),
    ).toBe('エージェントが見つかりません。')
    expect(formatFailureReason(new Error('workspace_no_available_members: none'))).toBe(
      '返信できるメンバーがいません。メンバーの一時停止を解除するか、メンバーを追加してください。',
    )
    expect(formatFailureReason(new Error('workspace_member_selection_required: none'))).toBe(
      '返信するメンバーを選んでください。',
    )
    expect(formatFailureReason(new Error('workspace_member_unavailable: agent'))).toBe(
      'このメンバーはワークスペースに参加していないため送信できません。宛先を確認してください。',
    )
    expect(formatFailureReason(new Error('agent_unavailable: agent is paused'))).toBe(
      'エージェントが停止中か削除済みのため操作できませんでした。今の状態を確認してください。',
    )
    expect(
      formatFailureReason(
        new Error('Unknown workspace message: 019abf00-0000-7000-8000-000000000001'),
      ),
    ).toBe('返信先のメッセージが見つかりません。返信先を解除してやり直してください。')
    expect(formatFailureReason(new Error('D1_ERROR: database is locked'))).toBe(
      '時間をおいてもう一度お試しください。',
    )
    expect(
      formatFailureReason(new Error('対象 019abf00-0000-7000-8000-000000000001 に失敗しました')),
    ).toBe('時間をおいてもう一度お試しください。')
    expect(formatFailureReason(new Error('すでに登録されています'))).toBe('すでに登録されています')
  })
})

it.each([
  ['401 {"type":"error","error":{"type":"authentication_error"}}', '認証に失敗しました'],
  ['400: {"message":"API key not valid. Please pass a valid API key."}', '認証に失敗しました'],
  ['xai API error (403): {"error":"permission"}', '権限がありません'],
  ['404: {"error":{"code":"model_not_found"}}', '別のモデルを選んで'],
  ['402: {"error":{"message":"Insufficient Balance"}}', '残高か利用枠が足りません'],
  ['OpenAI API error (429): {"code":"insufficient_quota"}', '残高か利用枠が足りません'],
  [
    'You have no credits remaining. Add credits to continue using the API at https://platform.openai.com/settings/organization/billing/.',
    '残高か利用枠が足りません',
  ],
  [
    'Rate limit reached for gpt-6-luna in organization org-1 on tokens per min',
    '利用上限に達しました',
  ],
  ['Our servers are currently overloaded. Please try again later.', '応答できませんでした'],
  ['429 {"error":{"type":"rate_limit_error"}}', '時間をおいて'],
  ['429: {"type":"usage_limit_reached"}', 'プランの利用上限'],
  ['400 {"error":{"message":"prompt is too long: 213462 tokens"}}', '内容が長すぎて'],
  ['{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}', '時間をおいて'],
  ['529 {"error":{"type":"overloaded_error"}}', '応答できませんでした'],
  ['{"type":"error","error":{"type":"overloaded_error"}}', '応答できませんでした'],
])('explains the provider failure %s', (raw, words) => {
  expect(formatFailureReason(new Error(raw))).toContain(words)
})

it('gives only the cause while a failure is being retried', () => {
  expect(formatFailureCause('529 overloaded')).toBe('プロバイダーが応答できませんでした。')
  expect(formatFailureCause('Connection error.')).toBeUndefined()
})

it('says why a workspace reply failed', () => {
  expect(formatFailureCause('workspace_turn_interrupted')).toContain('中断されました')
  expect(formatFailureCause('timeout')).toContain('タイムアウト')
})

describe('handoff failures', () => {
  it('explains a coded handoff refusal in the words of the card', () => {
    expect(formatFailureReason(new Error('handoff_conflict'))).toContain('提案の内容が更新')
    expect(formatFailureReason('handoff_destination_unavailable: room-1')).toContain(
      'このワークスペースには送信できません',
    )
  })
})

it('tells the failures that only new credentials solve', () => {
  for (const failure of [
    'API error (401): invalid x-api-key',
    'Incorrect API key provided: sk-…',
    new Error('credential_not_found: openai'),
  ])
    expect(isCredentialFailure(failure)).toBe(true)
  for (const failure of ['API error (502): gateway', 'credential_in_use', '429 slow down'])
    expect(isCredentialFailure(failure)).toBe(false)
})

it('tells the failures that another model solves', () => {
  for (const failure of [
    'OpenAI API error (404): {"code":"model_not_found"}',
    'API error (403): no access to this model',
    'usage_limit_reached',
  ]) {
    expect(isModelFailure(failure)).toBe(true)
    expect(formatFailureReason(failure)).toContain('モデル')
  }
  for (const failure of ['API error (401): invalid x-api-key', 'API error (502): gateway'])
    expect(isModelFailure(failure)).toBe(false)
})
