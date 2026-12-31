import { expect, it } from 'vite-plus/test'
import { withoutInterimText } from './interim-text.ts'

const text = (value: string, phase?: string) => ({
  type: 'text',
  text: value,
  textSignature: JSON.stringify({ v: 1, id: 'msg', ...(phase !== undefined && { phase }) }),
})
const call = { type: 'toolCall', name: 'web_search' }

it('drops a working remark only once the message also holds its final answer', () => {
  const remark = text('調べますね。', 'commentary')
  const answer = text('3件ありました。', 'final_answer')
  expect(withoutInterimText([remark, call, answer])).toEqual([call, answer])
  expect(withoutInterimText([remark, call])).toEqual([remark, call])
})

it('keeps text whose signature says nothing about its phase', () => {
  const parts = [
    text('一つめ'),
    { type: 'text', text: '二つめ', textSignature: '{broken' },
    { type: 'text', text: '三つめ', textSignature: 'msg_1' },
    text('四つめ', 'final_answer'),
  ]
  expect(withoutInterimText(parts)).toEqual(parts)
})
