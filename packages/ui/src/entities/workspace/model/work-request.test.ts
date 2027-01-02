import { expect, it } from 'vite-plus/test'
import { fileRequestSource } from './work-request.js'

const messages = [
  { messageId: 'first', actor: { kind: 'operator' as const } },
  { messageId: 'latest', actor: { kind: 'operator' as const } },
  { messageId: 'reply', actor: { kind: 'agent' as const, agentId: 'a', displayName: 'research' } },
]

it('uses the message the file came from when it is loaded', () => {
  expect(fileRequestSource({ sourceMessageId: 'first' }, messages)).toBe('first')
})

it('falls back to the latest operator message when the source is not selectable', () => {
  expect(fileRequestSource({ sourceMessageId: 'older-page' }, messages)).toBe('latest')
  expect(fileRequestSource({ sourceMessageId: 'reply' }, messages)).toBe('latest')
  expect(fileRequestSource({}, messages)).toBe('latest')
})

it('has no source before the operator has written', () => {
  expect(fileRequestSource({ sourceMessageId: 'older-page' }, [])).toBe('')
})
