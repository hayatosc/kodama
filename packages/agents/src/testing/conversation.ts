import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { expect, vi } from 'vite-plus/test'
import { createAgentModels } from '../domains/model-catalog/models.ts'
import {
  isMemoryAgentRequest,
  isSummaryRequest,
  requestBody,
  textResponse,
  toolCallResponse,
  toolResults,
} from './model.ts'
import { waitForAnswer } from './rpc.ts'
import { listPiEntryHeads, listPiEntryIds } from './test-db.ts'

const contextWindow =
  createAgentModels().getModel(env.DEFAULT_MODEL_PROVIDER, env.DEFAULT_MODEL_ID)?.contextWindow ?? 0
export const BLOCKING_USAGE = contextWindow
export const BACKGROUND_USAGE = contextWindow - 16_384 - 16_000
export const FILLER = ' filler'.repeat(2_000)

export function mockModel(options: {
  usage: (n: number) => number
  gate?: () => Promise<void> | undefined
  summary?: () => Response | undefined
  memory?: (body: string) => Response
  answer?: (body: string, n: number) => Response | undefined
}) {
  const bodies: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const body = requestBody(init)
    if (isMemoryAgentRequest(body)) {
      if (options.memory !== undefined) return options.memory(body)
      return toolResults(body) === 0
        ? toolCallResponse({ name: 'memory_decline', arguments: { reason: 'test' } })
        : textResponse('Declined.')
    }
    if (isSummaryRequest(body)) {
      await options.gate?.()
      return (
        options.summary?.() ??
        textResponse('Summary: the user set a codename and talked at length.')
      )
    }
    bodies.push(body)
    const n = bodies.length - 1
    return options.answer?.(body, n) ?? textResponse('OK', options.usage(n))
  })
  return bodies
}

export async function say(agentId: string, requestId: string, content: string) {
  await exports.default.sendMessage(agentId, { requestId, content })
  await waitForAnswer(agentId, requestId)
}

export const COMPACT_AFTER_TURN_7 = (n: number) => (n === 7 ? BLOCKING_USAGE : 5)

export async function compactedAgent(agentId: string, codename: string) {
  await say(agentId, 't0', `The codename is ${codename}.${FILLER}`)
  for (let turn = 1; turn < 7; turn++) await say(agentId, `t${turn}`, `Turn ${turn}.${FILLER}`)
  const previousHead = (await headOf(agentId)) ?? 0
  await say(agentId, 'big', `Turn 7.${FILLER}`)
  await say(agentId, 'compacts', 'Turn 8.')
  await expect
    .poll(async () => (await headOf(agentId)) ?? 0, { timeout: 10_000 })
    .toBeGreaterThan(previousHead)
}

export function headOf(agentId: string): Promise<number | undefined> {
  return runInDurableObject(env.AGENTS.getByName(agentId), (_instance, state) => {
    const row = listPiEntryHeads(state.storage.sql).findLast((entry) => entry.head !== null)
    return row?.head ?? undefined
  })
}

export function storedEntryIds(agentId: string): Promise<number[]> {
  return runInDurableObject(env.AGENTS.getByName(agentId), (_instance, state) =>
    listPiEntryIds(state.storage.sql).map((row) => row.id),
  )
}
