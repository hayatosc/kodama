import { describe, expect, it } from 'vite-plus/test'
import { draftWithRequest, requestBehind } from './direct-request.js'

const operator = { kind: 'operator' } as const
const agent = (agentId: string) => ({ kind: 'agent', agentId, displayName: agentId }) as const
const asked = { messageId: 'm1', actor: operator, content: '表をファイルにして' }
const answer = { messageId: 'm2', actor: agent('a'), content: '…', replyToMessageId: 'm1' }
const followUp = { messageId: 'm3', actor: agent('b'), content: '…', replyToMessageId: 'm2' }

describe('requestBehind', () => {
  it('finds the owner request, also through the reply of another member', () => {
    const messages = [asked, answer, followUp]
    expect(requestBehind(messages, answer)).toBe(asked)
    expect(requestBehind(messages, followUp)).toBe(asked)
  })

  it('finds nothing when the owner only sent files', () => {
    expect(requestBehind([{ ...asked, content: '' }, answer], answer)).toBeUndefined()
  })

  it('finds nothing when the request is not loaded or the replies loop', () => {
    expect(requestBehind([answer], answer)).toBeUndefined()
    const looping = { ...answer, replyToMessageId: 'm2' }
    expect(requestBehind([looping], looping)).toBeUndefined()
  })
})

describe('draftWithRequest', () => {
  it('keeps what was already being written and adds the request only once', () => {
    expect(draftWithRequest(' ', '頼み')).toBe('頼み')
    expect(draftWithRequest('書きかけ\n', '頼み')).toBe('書きかけ\n\n頼み')
    expect(draftWithRequest('書きかけ\n\n頼み', '頼み')).toBe('書きかけ\n\n頼み')
  })
})
