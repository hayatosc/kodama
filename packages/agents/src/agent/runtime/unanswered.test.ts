import { exports } from 'cloudflare:workers'
import { expect, it, vi } from 'vite-plus/test'
import { newAgentId } from '../../testing/management.ts'
import { requestBody, toolCallResponse } from '../../testing/model.ts'
import { modelResponse, useMockModel } from '../../testing/rpc.ts'

useMockModel()

async function requestsAfter(steerDuring: () => Response, content: string) {
  const id = await newAgentId()
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<Response>()
  const bodies: string[] = []
  vi.mocked(fetch)
    .mockImplementationOnce(async (_, init) => {
      bodies.push(requestBody(init))
      started.resolve()
      return release.promise
    })
    .mockImplementation(async (_, init) => {
      bodies.push(requestBody(init))
      return modelResponse('done')
    })
  await exports.default.sendMessage(id, { requestId: 'first', content: 'Total for August?' })
  await started.promise
  const body = new Response(
    await exports.default.send(id, { requestId: 'second', content, whenBusy: 'steer' }),
  ).text()
  release.resolve(steerDuring())
  await body
  return bodies
}

it('reminds the model of a request that a newer message interrupted', async () => {
  const [first, second] = await requestsAfter(
    () => toolCallResponse({ name: 'current_time', arguments: {} }),
    'Which invoices are unpaid?',
  )
  expect(first).not.toContain('Host note')
  expect(second).toMatch(/still working on .{1,4}Total for August\?/)
})

it('does not call a request unanswered once it has its answer', async () => {
  const bodies = await requestsAfter(() => modelResponse('August: 12'), 'Thanks. And July?')
  expect(bodies).toHaveLength(2)
  expect(bodies.join()).not.toContain('Host note')
})
