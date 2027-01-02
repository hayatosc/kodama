import { command, query } from '$app/server'
import * as v from 'valibot'
import { attempt, service } from './remote-common.js'

export const reviews = query(async () => service().listReviews())
export const reviewFindings = query(
  v.strictObject({
    repo: v.string(),
    number: v.number(),
    startedAt: v.string(),
    updatedAt: v.string(),
  }),
  async (input) => service().reviewFindings(input),
)
export const reviewSettings = query(async () => service().reviewSettings())
export const saveReviewSettings = command(
  v.strictObject({ provider: v.string(), modelId: v.string() }),
  async (input) => {
    const saved = await attempt(() => service().setReviewSettings(input))
    reviewSettings().set(saved)
  },
)
