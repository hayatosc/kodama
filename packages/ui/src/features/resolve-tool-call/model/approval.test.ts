import { describe, expect, test } from 'vite-plus/test'
import {
  argumentFields,
  bulkApprovable,
  creationProposal,
  formatArguments,
  formatDeadline,
  proposedAvatar,
} from './approval.js'
import type { DeferredCallView } from '@kodama/agents/protocol'

test('lists every argument, keeping text as written and nested values intact', () => {
  expect(
    argumentFields(
      '{"title":"一行目\\n二行目","draft":false,"tags":["a","b"],"mixed":["a",1],"note":null}',
    ),
  ).toEqual([
    { name: 'title', value: '一行目\n二行目' },
    { name: 'draft', value: 'false' },
    { name: 'tags', value: 'a\nb' },
    { name: 'mixed', value: '[\n  "a",\n  1\n]' },
    { name: 'note', value: 'null' },
  ])
  for (const input of ['not json', '[]', '"text"']) expect(argumentFields(input)).toEqual([])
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
  const creating = call('d', { toolName: 'create_agent' })
  expect(bulkApprovable([...plain, choosing, creating, call('e', { state: 'denied' })])).toEqual(
    plain,
  )
  expect(bulkApprovable([call('a'), creating])).toEqual([])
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
