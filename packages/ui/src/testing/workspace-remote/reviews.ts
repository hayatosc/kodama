import { fn } from 'storybook/test'

export const reviews = fn(() => ({
  current: [],
  refresh: fn(async () => undefined),
}))
export const reviewFindings = fn(() => ({
  current: [],
  refresh: fn(async () => undefined),
}))
export const reviewSettings = fn(() => ({
  current: { provider: 'meta', modelId: 'muse-ember-1.1' },
  refresh: fn(async () => undefined),
  set: fn(() => undefined),
}))
export const saveReviewSettings = fn(async () => undefined)
