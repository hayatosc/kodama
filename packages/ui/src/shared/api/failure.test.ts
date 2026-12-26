import { describe, expect, it } from 'vite-plus/test'
import { formatFailureReason, isRefused, isServiceRefusal, reasonOf } from './failure.js'

describe('isServiceRefusal', () => {
  it('treats validation and coded refusals as decided', () => {
    expect(isServiceRefusal(new TypeError('slug is taken: helper'))).toBe(true)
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
  it('translates known internal error codes and hides unknown raw codes', () => {
    expect(formatFailureReason(new Error('agent_not_found'))).toBe('エージェントが見つかりません。')
    expect(formatFailureReason({ status: 400, body: { message: 'invalid_slug' } })).toBe(
      'スラッグの形式が正しくありません。',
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
    expect(formatFailureReason(new Error('slug is taken: writer'))).toBe(
      'このスラッグはすでに使われています',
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
      'このメンバーは Workspace に参加していないため送信できません。宛先を確認してください。',
    )
    expect(formatFailureReason(new Error('agent_unavailable: agent is paused'))).toBe(
      'このエージェントは現在返信できない状態です。メンバーの状態を確認してください。',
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

describe('handoff failures', () => {
  it('explains a coded handoff refusal in the words of the card', () => {
    expect(formatFailureReason(new Error('handoff_conflict'))).toContain('提案の内容が更新')
    expect(formatFailureReason('handoff_destination_unavailable: room-1')).toContain(
      'このワークスペースには送信できません',
    )
  })
})
