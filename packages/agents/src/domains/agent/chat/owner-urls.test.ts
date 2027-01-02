import { env } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { InputSubmissionDraft } from '@earendil-works/pi-durable'
import { beforeAll, expect, it, vi } from 'vite-plus/test'
import { withHarness } from '../../../testing/harness.ts'
import { newAgentId, seedOnce } from '../../../testing/management.ts'
import { modelResponse, rpcRejection, useMockModel, waitForAnswer } from '../../../testing/rpc.ts'
import { listAllKnownUrls } from '../../../testing/test-db.ts'
import * as externalData from '../../object-storage/known-urls.ts'
import { submitOwnerInput } from './owner-urls.ts'

beforeAll(seedOnce)
useMockModel()

it('recovers only the original admitted owner URL after interruption before its grant', async () => {
  const id = await newAgentId()
  const stub = env.AGENTS.getByName(id)
  const peer = { senderAgentId: await newAgentId(), hop: 1 }
  const requestId = 'owner-before-grant'
  const original = 'https://example.org/original'
  const replacement = 'https://example.org/replacement'
  vi.spyOn(externalData, 'grantUrls').mockImplementationOnce(() => {
    throw new Error('grant interrupted')
  })
  expect(await rpcRejection(stub.sendMessage({ requestId, content: original }))).not.toBe(
    'accepted',
  )
  await waitForAnswer(id, requestId)
  const reopened = env.AGENTS.getByName(id)
  const known = () =>
    runInDurableObject(reopened, (_, { storage }) => listAllKnownUrls(storage.sql))
  const grants = await known()
  expect(grants).toMatchObject([{ url: original, source: 'owner' }])
  await reopened.sendMessage({ requestId, content: replacement })
  await reopened.sendMessage({ requestId, content: replacement }, peer)
  await reopened.sendMessage({ requestId: 'peer-first', content: replacement }, peer)
  await reopened.sendMessage({ requestId: 'peer-first', content: replacement })
  await waitForAnswer(id, 'peer-first')
  expect(await known()).toEqual(grants)
})

it('grants accepted owner input even if withdrawn, but not a URL rejected by Pi', async () => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<Response>()
  vi.mocked(fetch).mockImplementationOnce(async () => {
    started.resolve()
    return release.promise
  })
  await withHarness({}, async (harness, state) => {
    const root = await harness.root(BACKGROUND_CONTEXT)
    const submit = (draft: InputSubmissionDraft) =>
      submitOwnerInput(state, harness, draft, () => root.submit(draft, BACKGROUND_CONTEXT))
    await root.submit({ type: 'input', content: 'Busy' }, BACKGROUND_CONTEXT)
    await started.promise
    const queued = 'https://example.org/queued'
    try {
      const entry = { kind: 'kodama.operator-message' }
      await expect(
        submit({
          type: 'input',
          requestId: 'not-admitted',
          whenBusy: 'reject',
          content: 'https://example.org/rejected',
          entry,
        }),
      ).rejects.toThrow(/busy/i)
      const draft = {
        type: 'input',
        requestId: 'follow-up',
        whenBusy: 'followUp',
        content: queued,
        entry,
      } as const
      await submitOwnerInput(state, harness, draft, async () => {
        const admitted = await root.submit(draft, BACKGROUND_CONTEXT)
        expect(await admitted.abort(BACKGROUND_CONTEXT)).toBe('aborted')
        return admitted
      })
      expect(listAllKnownUrls(state.storage.sql)).toMatchObject([{ url: queued, source: 'owner' }])
    } finally {
      release.resolve(modelResponse())
      await root.waitForIdle(BACKGROUND_CONTEXT)
    }
  })
})
