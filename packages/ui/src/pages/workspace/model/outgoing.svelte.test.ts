/** The queue the composer shows while a follow-up has not been labeled yet. @module */

import { describe, expect, test } from 'vite-plus/test'
import { shownQueue } from './outgoing.svelte.js'
import type { OptimisticSend } from './transcript.js'

const echo = (requestId: string, submissionId?: number): OptimisticSend => ({
  requestId,
  agentId: 'agent',
  text: 'later',
  whenBusy: 'followUp',
  phase: 'sending',
  seenKeys: [],
  ...(submissionId === undefined ? {} : { submissionId }),
})

describe('shownQueue', () => {
  test('hides one unlabeled server row for each echo that has no submission yet', () => {
    expect(
      shownQueue(
        [{ submissionId: 4, mode: 'followUp', text: 'メッセージ（本文なし）' }],
        [echo('a')],
      ),
    ).toEqual([{ submissionId: expect.any(Number), mode: 'followUp', text: 'later' }])
    expect(
      shownQueue([{ submissionId: 4, mode: 'followUp', text: 'later' }], [echo('a', 4)]),
    ).toEqual([{ submissionId: 4, mode: 'followUp', text: 'later' }])
  })
})
