import { expect, it } from 'vite-plus/test'
import { parseReviewView, reviewViewParams } from './review-view.js'

it('keeps the chosen reviews in the address', () => {
  const view = { filter: '完了' as const, repo: 'team/mobile', pull: 'team/mobile #152' }
  expect(parseReviewView(new URLSearchParams(reviewViewParams(view).toString()))).toEqual(view)
})

it('leaves the first view out of the address', () => {
  const first = parseReviewView(new URLSearchParams('state=unknown'))
  expect(first).toEqual({ filter: '進行中', repo: '', pull: undefined })
  expect(reviewViewParams(first).size).toBe(0)
})
