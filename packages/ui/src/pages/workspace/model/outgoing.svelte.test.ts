/** The queue the composer shows while a follow-up has not been labeled yet. @module */

import { beforeEach, describe, expect, test, vi } from 'vite-plus/test'
import { createOutgoing, shownQueue } from './outgoing.svelte.js'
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

describe('outgoing store', () => {
  beforeEach(() => {
    const data = new Map<string, string>()
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value)
      },
      clear: () => {
        data.clear()
      },
    })
  })

  const follow = (requestId: string): OptimisticSend => ({
    requestId,
    agentId: 'agent',
    text: requestId === 'steer' ? 'steer me' : 'later',
    whenBusy: requestId === 'steer' ? 'steer' : 'followUp',
    phase: 'sending',
    seenKeys: ['e1'],
  })

  test('forgets a follow-up once it was queued and then drained, and keeps that out of storage', () => {
    sessionStorage.clear()
    const outgoing = createOutgoing()
    outgoing.add(follow('a'))
    outgoing.patch('a', { submissionId: 4 })
    outgoing.settle('agent', [], [{ submissionId: 4 }])
    expect(outgoing.all.map((send) => send.seenQueued)).toEqual([true])
    outgoing.settle('agent', [], [])
    expect(outgoing.all).toEqual([])
    expect(JSON.parse(sessionStorage.getItem('kodama.outgoing') ?? '[]')).toEqual([])
  })

  test('turns a restored unacked steer and follow-up into retries, and drops one the transcript already has', () => {
    const waiting = { ...follow('waiting'), text: 'nowhere' }
    const landed = follow('landed')
    sessionStorage.setItem('kodama.outgoing', JSON.stringify([follow('steer'), waiting, landed]))
    const outgoing = createOutgoing()
    outgoing.load()
    outgoing.reconcile(
      'agent',
      [
        { kind: 'user', key: 'e1', text: 'hello' },
        { kind: 'user', key: 'e2', text: 'later' },
      ],
      [],
    )
    expect(outgoing.all.map((send) => [send.requestId, send.phase])).toEqual([
      ['steer', 'failed'],
      ['waiting', 'failed'],
    ])
    expect(JSON.parse(sessionStorage.getItem('kodama.outgoing') ?? '[]')).toEqual([
      { ...follow('steer'), phase: 'failed' },
      { ...waiting, phase: 'failed' },
    ])
  })
})
