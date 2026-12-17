/** Journal retention, shared turns and agent isolation against real DO storage. @module */
import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import { newAgentId } from '../../testing/management.ts'
import { useMockModel, waitForAnswer } from '../../testing/rpc.ts'
import { chatRecorder } from '../runtime/chat-archive.ts'
import { recentChatSteps, pendingChatSteps } from './chat.repository.ts'

useMockModel()

it('bounds history and counts a shared tool failure once across submissions', async () => {
  const id = await newAgentId()
  for (const requestId of ['first', 'second']) {
    using sent = await exports.default.sendMessage(id, { requestId, content: 'hello' })
    await waitForAnswer(id, sent.requestId)
  }
  await runInDurableObject(env.AGENTS.getByName(id), (_, { storage }) => {
    const steps = recentChatSteps(storage)
    const ids = steps
      .filter((step) => step.message === 'chat.admitted')
      .flatMap((step) => step.submissionIds)
    const record = chatRecorder(storage, env)
    expect(ids).toHaveLength(2)
    for (let i = 0; i < 512; i++)
      record(ids, {
        message: 'chat.model.started',
        provider: 'openai',
        model: 'fixture',
        usageSeq: i,
      })
    record(ids, {
      message: 'chat.tool',
      entryId: 1,
      tool: 'current_time',
      error: 'invalid_arguments',
    })
    expect(pendingChatSteps(storage)).toBeGreaterThan(512)
  })
  using report = await exports.default.diagnostics(id)
  expect(report.truncated).toBe(true)
  expect(report.events).toHaveLength(512)
  expect(report.events[0]).toMatchObject({ usageSeq: 1 })
  expect(report.failureCounts).toEqual({ 'current_time.invalid_arguments': 1 })
  expect(report.submissions).toHaveLength(2)
  for (const row of report.submissions) expect(row.failureSeqs).toEqual([report.events.at(-1)?.seq])
  using other = await exports.default.diagnostics(await newAgentId())
  expect(other.events).toEqual([])
})
