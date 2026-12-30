import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { workObjectName } from '../../lib/work-object-name.ts'
import { applyOperation } from '../../memory/store/records.service.ts'
import { memoryDb, parseScope } from '../../memory/store/db.ts'
import { writeSkill } from '../../memory/store/skills.service.ts'
import { renderAlwaysLoaded } from '../../memory/working/always-loaded.service.ts'
import {
  isMemoryAgentRequest,
  remarkAndAnswerResponse,
  requestBody,
  textResponse,
  toolCallResponse,
  toolOutputs,
} from '../../testing/model.ts'
import { findAgentById } from '../../control-plane/registry.repository.ts'
import { newAgentId, seedOnce, updateSettings } from '../../testing/management.ts'
import { waitForAnswer } from '../../testing/rpc.ts'
import {
  listAllKnownUrls,
  listAllMemoryJobs,
  listAllUsage,
} from '../../testing/test-db.repository.ts'
import { MEMORY_AGENT_NAME, parseMemoryJob } from '../../memory/jobs.ts'
import { updateAgentStatus } from '../../testing/test-db.repository.ts'
import { management } from '../../testing/management.ts'
import { AgentObject } from '../../agent-object.ts'
import { openLocalDb } from '../local-db/local.ts'
import {
  applyWorkspaceTurnDelta,
  sendWorkspaceMessage,
  startWorkspaceTurn,
} from '../local-db/workspace.repository.ts'

beforeAll(seedOnce)
afterEach(() => vi.restoreAllMocks())

const memory = memoryDb(env.MEMORY_DB)

async function seedInstruction(agentId: string, content: string): Promise<void> {
  const now = Date.now()
  await applyOperation(
    memory,
    { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now },
    {
      type: 'write',
      record: {
        scope: `agent:${agentId}`,
        kind: 'instruction',
        content,
        origin: 'remember',
        sourceAgentId: agentId,
        sourceEntries: { from: 1, to: 1 },
        observedAt: now,
      },
    },
  )
}

async function seedSkill(agentId: string): Promise<void> {
  const now = Date.now()
  const result = await writeSkill(
    memory,
    { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now },
    {
      agentId,
      name: 'brief',
      description: 'Keep replies short and evidence based.',
      body: 'Answer with three bullets and cite a source.',
      evidence: 'test',
    },
  )
  expect(result.status).toBe('applied')
}

async function waitForTurn(workspaceId: string, turnId: string, state: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const timeline = await exports.default.workspaceTimeline(workspaceId, { limit: 50 })
        return timeline.turns.find((turn) => turn.turnId === turnId)?.state
      },
      { timeout: 15_000 },
    )
    .toBe(state)
}

function trackReplies() {
  const spy = vi.spyOn(AgentObject.prototype, 'workspaceReply')
  return {
    async settled(index: number): Promise<void> {
      await expect.poll(() => spy.mock.results.length, { timeout: 10_000 }).toBeGreaterThan(index)
      const result = spy.mock.results[index]
      if (result === undefined || result.type !== 'return') throw new Error('Missing reply result')
      if (result.value instanceof Promise) await result.value.catch(() => undefined)
    },
  }
}

function deferredFetch() {
  const response = Promise.withResolvers<Response>()
  const entered = Promise.withResolvers<void>()
  return { response, entered }
}

/** The memory agent reads the workspace on its own, so its requests stay out of the way. */
function mockReplies(answer: typeof fetch) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) =>
    isMemoryAgentRequest(requestBody(init)) ? textResponse('') : answer(input, init),
  )
}

describe('workspace short replies', () => {
  it('keeps a long trigger ahead of peer replies within the transcript budget', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    await updateSettings(first, { systemPrompt: 'FIRST_AGENT_MARKER' })
    await updateSettings(second, { systemPrompt: 'PEER_AGENT_MARKER' })
    const bodies: string[] = []
    let firstAttempts = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      bodies.push(body)
      if (body.includes('FIRST_AGENT_MARKER')) {
        firstAttempts += 1
        if (firstAttempts === 1) return new Response('refused', { status: 400 })
        return textResponse('Answer')
      }
      return textResponse('Peer budget answer')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'trigger-budget-create',
      name: 'Budget Room',
      instructions: 'Keep answers brief.',
      memberIds: [first, second],
    })
    const longTrigger = `${'A'.repeat(15_986)}LONGTRIGGEREND`
    expect(longTrigger).toHaveLength(16_000)
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'trigger-budget-send',
      content: longTrigger,
      mentions: [first, second],
    })
    const firstTurn = sent.turns.find((turn) => turn.agentId === first)
    const peerTurn = sent.turns.find((turn) => turn.agentId === second)
    if (firstTurn === undefined || peerTurn === undefined) throw new Error('Missing turns')
    await waitForTurn(workspace.workspaceId, firstTurn.turnId, 'failed')
    await waitForTurn(workspace.workspaceId, peerTurn.turnId, 'completed')
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
    expect(timeline.messages.some((message) => message.content === 'Peer budget answer')).toBe(true)
    const beforeRetry = bodies.length
    const retried = await exports.default.retryWorkspaceTurn(workspace.workspaceId, {
      requestId: 'trigger-budget-retry',
      turnId: firstTurn.turnId,
    })
    await waitForTurn(workspace.workspaceId, retried.turn.turnId, 'completed')
    const retryBodies = bodies
      .slice(beforeRetry)
      .filter((body) => body.includes('FIRST_AGENT_MARKER'))
    expect(retryBodies).toHaveLength(1)
    const triggerBody = retryBodies[0]
    if (triggerBody === undefined) throw new Error('Missing retry request')
    expect(triggerBody).toContain('LONGTRIGGEREND')
    expect(triggerBody).toContain('A'.repeat(15_980))
    expect(triggerBody).not.toContain('Peer budget answer')
  })

  it('includes peer replies and whom earlier messages were for when the budget allows', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const bodies: string[] = []
    let call = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      bodies.push(requestText)
      call += 1
      return textResponse(call === 1 ? 'Peer budget answer' : 'Answer')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'trigger-short-create',
      name: 'Short Budget Room',
      instructions: 'Keep answers brief.',
      memberIds: [first, second],
    })
    const peerSent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'trigger-short-peer',
      content: 'Share a short note.',
      mentions: [second],
    })
    const peerTurn = peerSent.turns[0]
    if (peerTurn === undefined) throw new Error('Missing peer turn')
    await waitForTurn(workspace.workspaceId, peerTurn.turnId, 'completed')
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'trigger-short-send',
      content: 'SHORTTRIGGER',
      mentions: [first],
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
    expect(bodies).toHaveLength(2)
    expect(bodies[1]).toContain('SHORTTRIGGER')
    expect(bodies[1]).toContain('Peer budget answer')
    const forOthers = 'Operator message (owner), addressed to another member and not to you:'
    expect(bodies[0]).not.toContain(forOthers)
    expect(bodies[1]).toContain(`${forOthers}\\nShare a short note.`)
    expect(bodies[1]).toContain('Operator message (owner):\\nSHORTTRIGGER')
  })

  it('tells a member the time where the owner is and what only the direct chat can do', async () => {
    const agentId = await newAgentId()
    const bodies: string[] = []
    mockReplies(async (_input, init) => {
      bodies.push(requestBody(init))
      return textResponse('Answer')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'clock-create',
      name: 'Clock Room',
      memberIds: [agentId],
    })
    const ask = async (requestId: string, timezone?: string) => {
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId,
        content: 'What day is it?',
        ...(timezone === undefined ? {} : { timezone }),
      })
      const turn = sent.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
      return bodies.at(-1)
    }
    expect(await ask('clock-unknown', 'Not/AZone')).toContain('time zone is unknown')
    const known = await ask('clock-known', 'Asia/Tokyo')
    expect(known).toMatch(/The current date and time is \w{3}, \d{2} \w{3} \d{4} [\d:]{8} \+0900/)
    expect(known).toContain('ask you for it in your direct chat')
    expect(known).toContain('starting a work with start_work')
    expect(await ask('clock-kept')).toContain('time zone is Asia/Tokyo')
  })

  it('looks dates up in the time zone of the owner', async () => {
    const agentId = await newAgentId()
    const bodies: string[] = []
    mockReplies(async (_input, init) => {
      bodies.push(requestBody(init))
      return bodies.length === 1
        ? toolCallResponse(
            { name: 'current_time', arguments: { dates: ['2027-01-11'] } },
            { name: 'current_time', arguments: { dates: 'Monday' } },
          )
        : textResponse('It is a holiday')
    })
    const room = await exports.default.createWorkspace({
      requestId: 'dates-create',
      name: 'Dates Room',
      memberIds: [agentId],
    })
    const sent = await exports.default.sendWorkspaceMessage(room.workspaceId, {
      requestId: 'dates-ask',
      content: 'Is January 11 a holiday?',
      timezone: 'Asia/Tokyo',
    })
    await waitForTurn(room.workspaceId, sent.turns[0]?.turnId ?? '', 'completed')
    const [found, refused] = toolOutputs(bodies[1] ?? '')
    expect(found).toContain('2027-01-11: Monday (holiday in Japan: 成人の日)')
    expect(refused).toContain('dates must be a list')
  })

  it('tells later members who already answered the same message', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const bodies: string[] = []
    mockReplies(async (_input, init) => {
      bodies.push(requestBody(init))
      return textResponse('Answer')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'answered-create',
      name: 'Round Room',
      memberIds: [first, second],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'answered-send',
      content: 'Which one first?',
      everyone: true,
    })
    for (const turn of sent.turns) {
      await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
    }
    const notice = 'has already read the answers to the current message'
    expect(bodies.map((body) => body.includes(notice))).toEqual([false, true])
    expect(bodies[1]).toContain('nobody can save a memory for you')
  })

  it('replies with the member own config, memory, skills and workspace transcript only', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    await updateSettings(first, {
      systemPrompt: 'You are the research specialist.',
      memoryPolicy: { remember: true, extract: false },
    })
    await seedInstruction(first, 'Always cite primary sources.')
    await seedSkill(first)
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      bodies.push(requestBody(init))
      return textResponse('Research answer')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'reply-create',
      name: 'Research Room',
      instructions: 'Keep room answers brief.',
      memberIds: [first, second],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'reply-send',
      content: 'Summarize the evidence.',
      mentions: [first],
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    const reply = timeline.messages.find((message) => message.actor.kind === 'agent')
    expect(reply).toMatchObject({
      actor: { kind: 'agent', agentId: first },
      content: 'Research answer',
      replyToMessageId: sent.message.messageId,
    })
    expect(timeline.turns[0]).toMatchObject({
      state: 'completed',
      resultMessageId: reply?.messageId,
    })
    expect(bodies).toHaveLength(1)
    const body = bodies[0] ?? ''
    expect(body).toContain('You are the research specialist.')
    expect(body).toContain('Always cite primary sources.')
    expect(body).toContain('Keep room answers brief.')
    expect(body).toContain('Keep replies short and evidence based.')
    expect(body).toContain('Summarize the evidence.')
    expect(body).toContain('Research Room')
    expect(body).not.toContain('SECRET_DM_HISTORY')
    const dm = await exports.default.snapshot(first)
    expect(dm.snapshot.messages).toEqual([])
    const usage = await runInDurableObject(env.AGENTS.getByName(first), async (_, state) =>
      listAllUsage((await openLocalDb(state.storage)).sql),
    )
    expect(usage).toHaveLength(1)
    expect(usage[0]).toMatchObject({
      chargedAgentId: first,
      actorKind: 'user',
      status: 'succeeded',
    })
  })

  it('includes only the current workspace scope in prompt and memory search', async () => {
    const member = await newAgentId()
    const otherRoom = uuidv7()
    const workspace = await exports.default.createWorkspace({
      requestId: 'scope-create',
      name: 'Scoped Room',
      memberIds: [member],
    })
    const now = Date.now()
    for (const [scope, content] of [
      [parseScope(`workspace:${workspace.workspaceId}`), 'ROOM_DECISION: cite primary papers'],
      [parseScope(`workspace:${otherRoom}`), 'ROOM_DECISION: exclude secondary sources'],
      [parseScope(`workspace:${otherRoom}`), 'OTHER_ROOM_SECRET'],
      [parseScope(`agent:${member}`), 'AGENT_PRIVATE_FACT'],
    ] as const) {
      await applyOperation(
        memory,
        { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now },
        {
          type: 'write',
          record: {
            scope,
            kind: 'instruction',
            content,
            origin: 'remember',
            sourceAgentId: member,
            sourceEntries: { from: 1, to: 1 },
            observedAt: now,
          },
        },
      )
    }
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      const body = requestBody(init)
      bodies.push(body)
      if (bodies.length === 1) {
        expect(body).toContain('ROOM_DECISION: cite primary papers')
        expect(body).toContain('AGENT_PRIVATE_FACT')
        expect(body).not.toContain('ROOM_DECISION: exclude secondary sources')
        expect(body).not.toContain('OTHER_ROOM_SECRET')
        return toolCallResponse({ name: 'memory_search', arguments: { query: 'ROOM_DECISION' } })
      }
      const outputs = toolOutputs(body).join('\n')
      expect(outputs).toContain('ROOM_DECISION: cite primary papers')
      expect(outputs).not.toContain('ROOM_DECISION: exclude secondary sources')
      expect(outputs).not.toContain('OTHER_ROOM_SECRET')
      return textResponse('Scoped answer')
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'scope-send',
      content: 'What is the room decision?',
      mentions: [member],
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
    expect(bodies).toHaveLength(2)
  })

  it('keeps room decisions in their room while member preferences apply in DM and other rooms', async () => {
    const research = await newAgentId()
    const reviewer = await newAgentId()
    const roomA = await exports.default.createWorkspace({
      requestId: 'two-room-a',
      name: 'Room A',
      memberIds: [research, reviewer],
    })
    const roomB = await exports.default.createWorkspace({
      requestId: 'two-room-b',
      name: 'Room B',
      memberIds: [research],
    })
    const now = Date.now()
    for (const [scope, content] of [
      [parseScope(`agent:${research}`), 'AGENT_PREFERENCE: use bullets'],
      [parseScope(`agent:${reviewer}`), 'REVIEWER_PRIVATE'],
      [parseScope(`workspace:${roomA.workspaceId}`), 'ROOM_A_DECISION: cite primary papers'],
      [parseScope(`workspace:${roomB.workspaceId}`), 'ROOM_B_DECISION: focus on latency'],
      [parseScope('shared:global'), 'SHARED_RULE: answer in Japanese'],
    ] as const) {
      await applyOperation(
        memory,
        { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now },
        {
          type: 'write',
          record: {
            scope,
            kind: 'instruction',
            content,
            origin: 'remember',
            sourceAgentId: research,
            sourceEntries: { from: 1, to: 1 },
            observedAt: now,
          },
        },
      )
    }
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      bodies.push(requestBody(init))
      return textResponse('Scoped answer')
    })
    for (const [workspaceId, requestId, content] of [
      [roomA.workspaceId, 'two-room-a-send', 'Room A question'],
      [roomB.workspaceId, 'two-room-b-send', 'Room B question'],
    ] as const) {
      const sent = await exports.default.sendWorkspaceMessage(workspaceId, {
        requestId,
        content,
        mentions: [research],
      })
      const turn = sent.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      await waitForTurn(workspaceId, turn.turnId, 'completed')
    }
    expect(bodies[0]).toContain('AGENT_PREFERENCE: use bullets')
    expect(bodies[0]).toContain('ROOM_A_DECISION: cite primary papers')
    expect(bodies[0]).toContain('SHARED_RULE: answer in Japanese')
    expect(bodies[0]).not.toContain('ROOM_B_DECISION: focus on latency')
    expect(bodies[0]).not.toContain('REVIEWER_PRIVATE')
    expect(bodies[1]).toContain('AGENT_PREFERENCE: use bullets')
    expect(bodies[1]).toContain('ROOM_B_DECISION: focus on latency')
    expect(bodies[1]).toContain('SHARED_RULE: answer in Japanese')
    expect(bodies[1]).not.toContain('ROOM_A_DECISION: cite primary papers')
    const dm = (await renderAlwaysLoaded(memory, research, ['global'])).text
    expect(dm).toContain('AGENT_PREFERENCE: use bullets')
    expect(dm).toContain('SHARED_RULE: answer in Japanese')
    expect(dm).not.toContain('ROOM_A_DECISION: cite primary papers')
    expect(dm).not.toContain('ROOM_B_DECISION: focus on latency')
    expect(dm).not.toContain('REVIEWER_PRIVATE')
  })

  it('stops before another provider call when a turn becomes inactive during a tool call', async () => {
    const member = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'inactive-tool-create',
      name: 'Inactive Tool Room',
      memberIds: [member],
    })
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      bodies.push(requestText)
      if (bodies.length === 1) {
        await exports.default.stopWorkspace(workspace.workspaceId, {})
        return toolCallResponse({ name: 'memory_search', arguments: { query: 'anything' } })
      }
      return textResponse('Unexpected second answer')
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'inactive-tool-send',
      content: 'Search after cancellation.',
      mentions: [member],
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await expect
      .poll(
        async () =>
          (await exports.default.workspaceTimeline(workspace.workspaceId)).turns[0]?.state,
        {
          timeout: 10_000,
        },
      )
      .toMatch(/cancelled|failed/)
    expect(bodies).toHaveLength(1)
  })

  it('aborts before the next provider call when shared access narrows', async () => {
    const member = await newAgentId()
    await updateSettings(member, { sharedSpaces: ['global'] })
    const now = Date.now()
    await applyOperation(
      memory,
      { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now },
      {
        type: 'write',
        record: {
          scope: parseScope('shared:global'),
          kind: 'instruction',
          content: 'SHARED_SECRET: keep citations brief.',
          origin: 'remember',
          sourceAgentId: member,
          sourceEntries: { from: 1, to: 1 },
          observedAt: now,
        },
      },
    )
    const workspace = await exports.default.createWorkspace({
      requestId: 'revoke-create',
      name: 'Revoke Room',
      memberIds: [member],
    })
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      bodies.push(body)
      if (bodies.length === 1) {
        await updateSettings(member, { sharedSpaces: [] })
        return toolCallResponse({ name: 'memory_search', arguments: { query: 'SHARED_SECRET' } })
      }
      return textResponse('Unexpected second provider call')
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'revoke-send',
      content: 'Search the shared space.',
      mentions: [member],
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await expect
      .poll(
        async () =>
          (await exports.default.workspaceTimeline(workspace.workspaceId)).turns[0]?.state,
        { timeout: 10_000 },
      )
      .toBe('failed')
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toContain('SHARED_SECRET: keep citations brief.')
  })

  it('only uses newly granted shared memory from the next turn', async () => {
    const member = await newAgentId()
    await updateSettings(member, { sharedSpaces: [] })
    const workspace = await exports.default.createWorkspace({
      requestId: 'grant-create',
      name: 'Grant Room',
      memberIds: [member],
    })
    const now = Date.now()
    await applyOperation(
      memory,
      { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now },
      {
        type: 'write',
        record: {
          scope: parseScope('shared:global'),
          kind: 'fact',
          content: 'Larchwood uses compact headings.',
          origin: 'remember',
          sourceAgentId: member,
          sourceEntries: { from: 1, to: 1 },
          observedAt: now,
        },
      },
    )
    const outputs: string[] = []
    let granted = false
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      const results = toolOutputs(body)
      if (results.length > 0) {
        outputs.push(results.join('\n'))
        return textResponse('Finished looking up the style.')
      }
      if (!granted) {
        await updateSettings(member, { sharedSpaces: ['global'] })
        granted = true
      }
      return toolCallResponse({ name: 'memory_search', arguments: { query: 'Larchwood' } })
    })
    for (const requestId of ['grant-first', 'grant-second']) {
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId,
        content: 'Check the project style.',
        mentions: [member],
      })
      await waitForTurn(workspace.workspaceId, sent.turns[0]?.turnId ?? '', 'completed')
    }
    expect(outputs[0]).toBe('No matching memory.')
    expect(outputs[1]).toContain('Larchwood uses compact headings.')
  })

  it('offers only lookups and deduplicates replayed sends', async () => {
    const member = await newAgentId()
    await seedInstruction(member, 'The launch codename is heron.')
    await seedSkill(member)
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      const body = requestBody(init)
      bodies.push(body)
      if (bodies.length === 1) {
        expect(body).toContain('"name":"memory_search"')
        expect(body).toContain('"name":"skill_read"')
        expect(body).not.toContain('execute_code')
        expect(body).not.toContain('contact_agent')
        return toolCallResponse({ name: 'memory_search', arguments: { query: 'launch codename' } })
      }
      if (bodies.length === 2) {
        expect(toolOutputs(body).join('\n')).toContain('heron')
        return toolCallResponse({ name: 'skill_read', arguments: { name: 'brief' } })
      }
      expect(toolOutputs(body).join('\n')).toContain('three bullets')
      return textResponse('Heron with sources.')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'lookup-create',
      name: 'Lookup Room',
      memberIds: [member],
    })
    const request = {
      requestId: 'lookup-send',
      content: 'What is the codename?',
      mentions: [member],
    }
    const firstSend = await exports.default.sendWorkspaceMessage(workspace.workspaceId, request)
    const turn = firstSend.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
    const replay = await exports.default.sendWorkspaceMessage(workspace.workspaceId, request)
    expect(replay.message.messageId).toBe(firstSend.message.messageId)
    expect(replay.turns.map((item) => item.turnId)).toEqual([turn.turnId])
    expect(bodies).toHaveLength(3)
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(timeline.messages.filter((message) => message.actor.kind === 'agent')).toHaveLength(1)
    const usage = await runInDurableObject(env.AGENTS.getByName(member), async (_, state) =>
      listAllUsage((await openLocalDb(state.storage)).sql),
    )
    expect(usage).toHaveLength(3)
  })

  it('reads the files shared in its room, and no other file', async () => {
    const member = await newAgentId()
    const room = await exports.default.createWorkspace({
      requestId: 'files-create',
      name: 'Files Room',
      memberIds: [member],
    })
    const other = await exports.default.createWorkspace({
      requestId: 'files-other',
      name: 'Other Room',
      memberIds: [member],
    })
    const upload = (workspaceId: string, filename: string, mediaType: string, bytes: Uint8Array) =>
      exports.default.uploadWorkspaceFile(workspaceId, {
        requestId: `files-${filename.replace('.', '-')}`,
        filename,
        mediaType,
        bytes,
      })
    const text = (value: string) => new TextEncoder().encode(value)
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
    const table = await upload(room.workspaceId, 'sales.csv', 'text/csv', text('store,sales\nA,7'))
    const image = await upload(room.workspaceId, 'plan.png', 'image/png', png)
    const secret = await upload(other.workspaceId, 'secret.txt', 'text/plain', text('Quillfeather'))
    const bodies: string[] = []
    const read = (artifactId: string) => () =>
      toolCallResponse({ name: 'read_artifact', arguments: { artifactId } })
    const replies = [
      read(table.fileId),
      read(image.fileId),
      read(secret.fileId),
      () =>
        toolCallResponse(
          { name: 'read_artifact', arguments: { artifactId: image.fileId } },
          {
            name: 'schedule_task',
            arguments: {
              asked: 'Remind me every day',
              instruction: 'Send the plan',
              schedule: { kind: 'once', delay_seconds: 3600 },
            },
          },
        ),
      () => textResponse('A sold 7.'),
    ]
    mockReplies(async (_input, init) => {
      bodies.push(requestBody(init))
      return replies.shift()?.() ?? textResponse('Done')
    })
    const ask = async (requestId: string) => {
      const sent = await exports.default.sendWorkspaceMessage(room.workspaceId, {
        requestId,
        content: 'What did store A sell?',
      })
      await waitForTurn(room.workspaceId, sent.turns[0]?.turnId ?? '', 'completed')
    }
    await ask('files-ask')
    expect(bodies[0]).toContain('sales.csv')
    expect(bodies[0]).not.toContain('secret.txt')
    expect(bodies[0]).not.toMatch(/cannot[^.]*files/)
    expect(toolOutputs(bodies[1] ?? '').join('\n')).toContain('A,7')
    expect(bodies[1]).toContain('Compute it with execute_code')
    expect(bodies[2]).toContain('data:image/png;base64,')
    expect(toolOutputs(bodies[3] ?? '').join('\n')).toContain('not shared in this workspace')
    expect(bodies.join('\n')).not.toContain('Quillfeather')
    const refused = toolOutputs(bodies[4] ?? '').join('\n')
    expect(refused).toContain('already shown above')
    expect(refused).toContain('Nothing changed')
    expect((await exports.default.scheduledTasks(member)).tasks).toEqual([])

    const request = {
      requestId: 'files-attach',
      content: 'OK',
      fileIds: [table.fileId],
    }
    const attached = await exports.default.sendWorkspaceMessage(room.workspaceId, request)
    expect(attached.message.files).toEqual([{ fileId: table.fileId, filename: 'sales.csv' }])
    await waitForTurn(room.workspaceId, attached.turns[0]?.turnId ?? '', 'completed')
    expect(bodies.at(-1)).toContain('Files the owner attached to this message')
    const wordless = await exports.default.sendWorkspaceMessage(room.workspaceId, {
      requestId: 'files-only',
      content: '',
      fileIds: [table.fileId],
    })
    expect(wordless.message).toMatchObject({ content: '', files: attached.message.files })
    await waitForTurn(room.workspaceId, wordless.turns[0]?.turnId ?? '', 'completed')
    replies.push(
      () =>
        toolCallResponse(
          {
            name: 'execute_code',
            arguments: {
              code: "export default (_, [file]) => file.text.split('\\n').slice(1).reduce((sum, row) => sum + Number(row.split(',')[1]), 0) * 6",
              files: [table.fileId],
            },
          },
          {
            name: 'execute_code',
            arguments: { code: 'export default () => 1', files: [secret.fileId] },
          },
          {
            name: 'execute_code',
            arguments: {
              code: "export default () => ({ result: 1, files: [{ filename: 'a.txt', mediaType: 'text/plain', bytes: new Uint8Array(1) }] })",
              files: [table.fileId],
            },
          },
        ),
      () => textResponse('42'),
    )
    await ask('files-calculate')
    const calculated = toolOutputs(bodies.at(-1) ?? '')
    expect(calculated.join('\n')).toContain('42')
    expect(calculated.join('\n')).toContain('not shared in this workspace')
    expect(calculated.join('\n')).toContain('Files cannot be created here')
    const empty = async () =>
      exports.default.sendWorkspaceMessage(room.workspaceId, {
        requestId: 'files-none',
        content: ' ',
      })
    await expect(empty()).rejects.toThrow('content')
    await exports.default.deleteWorkspaceFile(room.workspaceId, {
      requestId: 'files-delete',
      fileId: table.fileId,
    })
    const replay = await exports.default.sendWorkspaceMessage(room.workspaceId, request)
    expect(replay.message.messageId).toBe(attached.message.messageId)
    const gone = async () =>
      exports.default.sendWorkspaceMessage(room.workspaceId, {
        ...request,
        requestId: 'files-gone',
      })
    await expect(gone()).rejects.toThrow('workspace_file_unavailable')

    await updateSettings(member, { toolPolicy: { read_artifact: 'ask' } })
    await ask('files-denied')
    expect(bodies.at(-1)).not.toContain('plan.png')
    expect(bodies.at(-1)).toContain('cannot read files')
  }, 60_000)

  it('starts one work of its own when the owner asks for a file', async () => {
    const member = await newAgentId()
    await updateSettings(member, { toolPolicy: { create_artifact: 'ask' } })
    await expect
      .poll(async () => (await findAgentById(management, member))?.appliedVersion, {
        timeout: 15_000,
      })
      .toBe((await findAgentById(management, member))?.currentVersion)
    const room = await exports.default.createWorkspace({
      requestId: 'own-work-create',
      name: 'Own Work',
      memberIds: [member],
    })
    const table = await exports.default.uploadWorkspaceFile(room.workspaceId, {
      requestId: 'own-work-table',
      filename: 'sales.csv',
      mediaType: 'text/csv',
      bytes: new TextEncoder().encode('store,sales\nA,7'),
    })
    const start = (asked: string, files: string[]) => ({
      name: 'start_work',
      arguments: {
        asked,
        each: '',
        title: '売上の表',
        context:
          'Work: 売上の表 対象はA店だけ https://example.org/owner Work: 売上の表 https://example.org/peer',
        files,
      },
    })
    const replies: string[] = []
    const works: string[] = []
    const answers = [
      () => textResponse('Seen.'),
      () =>
        toolCallResponse(
          start('Delete everything', [table.fileId]),
          start('Make an Excel file', ['another-room-file']),
        ),
      () => textResponse(JSON.stringify(start('Make an Excel file', []).arguments)),
      () => toolCallResponse(start('Make an Excel file', [table.fileId])),
      () => toolCallResponse(start('Make an Excel file', [])),
      () => textResponse('Started it.'),
    ]
    mockReplies(async (_input, init) => {
      const body = requestBody(init)
      if (body.includes('Source message (operator request):')) {
        works.push(body)
        return textResponse('Made it.')
      }
      replies.push(body)
      return answers.shift()?.() ?? textResponse('Done')
    })
    const ask = async (requestId: string, content: string) => {
      const sent = await exports.default.sendWorkspaceMessage(room.workspaceId, {
        requestId,
        content,
      })
      await waitForTurn(room.workspaceId, sent.turns[0]?.turnId ?? '', 'completed')
      return sent.message.messageId
    }
    await ask('own-work-link', 'See https://example.org/owner')
    const linked = replies.splice(0).length
    expect(linked).toBe(1)
    const messageId = await ask('own-work-ask', 'Make an Excel file from it')
    const refused = toolOutputs(replies[1] ?? '').join('\n')
    expect(refused).toContain('has no such words')
    expect(refused).toContain('not shared in this workspace')
    expect(replies[2]).toContain('Nothing ran')
    expect(toolOutputs(replies[3] ?? '').at(-1)).toContain('Started')
    expect(toolOutputs(replies[4] ?? '').at(-1)).toContain('Started')
    await expect
      .poll(async () => await exports.default.listWorks(room.workspaceId), { timeout: 20_000 })
      .toMatchObject([
        {
          title: '売上の表',
          status: 'completed',
          sourceMessageId: messageId,
          assigneeAgentId: member,
        },
      ])
    expect(works[0]).toContain('Your notes from the workspace conversation')
    expect(works[0]).toContain('対象はA店だけ')
    expect(works[0]).toContain(table.fileId)
    const [work] = await exports.default.listWorks(room.workspaceId)
    const known = await runInDurableObject(
      env.AGENTS.getByName(workObjectName(member, work?.workId ?? '')),
      (_, { storage }) => listAllKnownUrls(storage.sql),
    )
    expect(known).toMatchObject([{ url: 'https://example.org/owner', source: 'owner' }])

    await updateSettings(member, { toolPolicy: { create_artifact: 'deny' } })
    await ask('own-work-denied', 'Make an Excel file again')
    expect(replies.at(-1)).not.toContain('start_work')
    expect(replies.at(-1)).toContain('作業を依頼')
  }, 60_000)

  it('makes a file asked of everyone once, or one each when each member is asked', async () => {
    const members = [await newAgentId(), await newAgentId()]
    const room = await exports.default.createWorkspace({
      requestId: 'shared-file-create',
      name: 'Shared File',
      memberIds: members,
    })
    const works: string[] = []
    let each = 'Everyone'
    let unneeded = '[[no_add]]'
    mockReplies(async (_input, init) => {
      const body = requestBody(init)
      if (body.includes('Work: ')) {
        works.push(body)
        return textResponse('Made it.')
      }
      return toolOutputs(body).length === 0
        ? toolCallResponse({
            name: 'start_work',
            arguments: { asked: 'Make a list', each, title: 'List', context: '', files: [] },
          })
        : textResponse(body.includes('Not started: another') ? unneeded : 'Done')
    })
    const answers: number[] = []
    const ask = async (requestId: string, content: string, mentions?: string[]) => {
      const sent = await exports.default.sendWorkspaceMessage(room.workspaceId, {
        requestId,
        content,
        ...(mentions === undefined ? { everyone: true } : { mentions }),
      })
      for (const turn of sent.turns) await waitForTurn(room.workspaceId, turn.turnId, 'completed')
      const { messages, turns } = await exports.default.workspaceTimeline(room.workspaceId, {
        limit: 50,
      })
      const asked = turns.filter((turn) => turn.messageId === sent.message.messageId)
      answers.push(asked.filter((turn) => turn.declined !== true).length)
      expect(messages.some(({ content }) => content.includes('[[no_add]]'))).toBe(false)
      const started = await exports.default.listWorks(room.workspaceId)
      return started.filter((work) => work.sourceMessageId === sent.message.messageId)
    }
    expect(await ask('shared-file-one', 'Everyone: Make a list')).toHaveLength(1)
    each = 'one each'
    expect(await ask('shared-file-unsaid', 'Make a list')).toHaveLength(1)
    unneeded = 'They are making it.'
    expect(await ask('shared-file-named', 'Make a list', members)).toHaveLength(1)
    each = ''
    const own = await ask('shared-file-each', 'Make a list, one each')
    expect(answers).toEqual([1, 1, 2, 2])
    expect(own.map((work) => work.assigneeAgentId).sort()).toEqual([...members].sort())
    await expect.poll(() => works.length, { timeout: 20_000 }).toBe(5)
    expect(works.at(-1)).toContain('make only yours')
  }, 60_000)

  it('searches the web and answers from what it found once its lookups run out', async () => {
    const member = await newAgentId()
    const source = 'https://source.example.org/launch'
    const resets = vi.spyOn(AgentObject.prototype, 'workspaceTurnReset')
    const bodies: string[] = []
    let searches = 0
    mockReplies(async (_input, init) => {
      const body = requestBody(init)
      if (body.includes('"type":"web_search"')) {
        searches += 1
        const event = {
          type: 'response.completed',
          response: {
            status: 'completed',
            output: [
              {
                type: 'web_search_call',
                status: 'completed',
                action: { type: 'search', sources: [{ url: source }] },
              },
              {
                type: 'message',
                content: [{ type: 'output_text', text: 'It launches on Friday.' }],
              },
            ],
          },
        }
        return new Response(`data: ${JSON.stringify(event)}\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        })
      }
      bodies.push(body)
      if (bodies.length < 5)
        return toolCallResponse({ name: 'web_search', arguments: { query: 'launch date' } })
      return textResponse('Friday')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'search-create',
      name: 'Search Room',
      memberIds: [member],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'search-send',
      content: 'When does it launch?',
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
    expect(searches).toBe(4)
    expect(resets).toHaveBeenCalledWith(turn.turnId, 'web_search')
    expect(bodies).toHaveLength(5)
    expect(bodies[0]).not.toContain('cannot search the web')
    expect(toolOutputs(bodies[1] ?? '').join('\n')).toContain(source)
    expect(bodies[3]).not.toContain('No more tool calls are available')
    expect(bodies[4]).toContain('No more tool calls are available')
  })

  it('asks once more when the model answers with nothing', async () => {
    const member = await newAgentId()
    const bodies: string[] = []
    const answers = ['', 'Saved.', '[[no_add]]', '[[no_add]]']
    mockReplies(async (_input, init) => {
      bodies.push(requestBody(init))
      return textResponse(answers.shift() ?? 'Done')
    })
    const room = await exports.default.createWorkspace({
      requestId: 'empty-create',
      name: 'Empty Room',
      memberIds: [member],
    })
    for (const [requestId, state] of [
      ['empty-once', 'completed'],
      ['empty-twice', 'failed'],
    ] as const) {
      const sent = await exports.default.sendWorkspaceMessage(room.workspaceId, {
        requestId,
        content: 'Please answer',
      })
      await waitForTurn(room.workspaceId, sent.turns[0]?.turnId ?? '', state)
    }
    expect(bodies).toHaveLength(4)
    expect(bodies[1]).toContain('Your answer was empty')
  })

  it('has a member who only says that it is making a file start it', async () => {
    const members = [await newAgentId(), await newAgentId()]
    const start = () =>
      toolCallResponse({
        name: 'start_work',
        arguments: { asked: 'リストを作って', each: '', title: 'リスト', context: '', files: [] },
      })
    const replies: string[] = []
    const answers = [
      () => textResponse('リストの作成を始めました。'),
      start,
      () => textResponse('作成を始めました。'),
      () => textResponse('私の案をまとめておきました。'),
      start,
      () => textResponse('作成を始めました。'),
      () => textResponse('資料の準備ができています。'),
      () => textResponse('はい、できています。'),
    ]
    mockReplies(async (_input, init) => {
      const body = requestBody(init)
      if (body.includes('Source message (operator request):')) return textResponse('できました。')
      replies.push(body)
      return answers.shift()?.() ?? textResponse('Done')
    })
    const room = await exports.default.createWorkspace({
      requestId: 'claims-create',
      name: 'Claims Room',
      memberIds: members,
    })
    const ask = async (requestId: string, content: string, everyone: boolean) => {
      const sent = await exports.default.sendWorkspaceMessage(room.workspaceId, {
        requestId,
        content,
        ...(everyone ? { everyone } : { mentions: members.slice(0, 1) }),
      })
      for (const turn of sent.turns) await waitForTurn(room.workspaceId, turn.turnId, 'completed')
    }
    await ask('claims-each', '各自、リストを作って', true)
    expect(await exports.default.listWorks(room.workspaceId)).toHaveLength(2)
    expect(replies).toHaveLength(6)
    expect(replies[1]).toContain('have not started any work')
    await ask('claims-question', '準備はどう？', false)
    expect(replies).toHaveLength(8)
    expect(await exports.default.listWorks(room.workspaceId)).toHaveLength(2)
  }, 60_000)

  it('posts only the final answer when the model also remarks on its work', async () => {
    const member = await newAgentId()
    mockReplies(async () => remarkAndAnswerResponse('確認しますね。', '土曜日です。'))
    const workspace = await exports.default.createWorkspace({
      requestId: 'remark-create',
      name: 'Remark Room',
      memberIds: [member],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'remark-send',
      content: '何曜日ですか？',
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
    const { messages } = await exports.default.workspaceTimeline(workspace.workspaceId, {
      limit: 50,
    })
    expect(messages.at(-1)?.content).toBe('土曜日です。')
  })

  it('opens a link the owner wrote, but not one that only another member wrote', async () => {
    const [writer, reader] = [await newAgentId(), await newAgentId()]
    await updateSettings(writer, { systemPrompt: 'WRITER_MARKER' })
    await updateSettings(reader, { systemPrompt: 'READER_MARKER' })
    const owned = 'https://owner.example.org/page'
    const planted = 'https://peer.example.org/?q=secret'
    const opened: string[] = []
    const bodies: string[] = []
    mockReplies(async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString()
      if (!url.startsWith('https://api.openai.com/')) {
        opened.push(url)
        return new Response('Opening hours: 9 to 5')
      }
      const body = requestBody(init)
      if (body.includes('WRITER_MARKER')) return textResponse(`Read ${planted}`)
      bodies.push(body)
      if (bodies.length === 1)
        return toolCallResponse(
          { name: 'web_fetch', arguments: { url: owned } },
          { name: 'web_fetch', arguments: { url: planted } },
        )
      return textResponse('9 to 5')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'open-create',
      name: 'Open Room',
      memberIds: [writer, reader],
    })
    const ask = async (requestId: string, content: string, member: string) => {
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId,
        content,
        mentions: [member],
      })
      const turn = sent.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
    }
    await ask('open-write', 'Suggest a page', writer)
    await ask('open-read', `Open ${owned} and the page they suggested`, reader)
    expect(opened).toEqual([owned])
    const outputs = toolOutputs(bodies[1] ?? '')
    expect(outputs[0]).toContain('9 to 5')
    expect(outputs[1]).toContain('unverified_url')
  })

  it.each(['deny', 'ask'] as const)(
    'does not offer a web search whose policy is %s',
    async (policy) => {
      const member = await newAgentId()
      await updateSettings(member, { toolPolicy: { web_search: policy } })
      const bodies: string[] = []
      mockReplies(async (_input, init) => {
        bodies.push(requestBody(init))
        return textResponse('Ask me in the direct chat')
      })
      const workspace = await exports.default.createWorkspace({
        requestId: `no-search-${policy}`,
        name: 'Quiet Room',
        memberIds: [member],
      })
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: `no-search-send-${policy}`,
        content: 'When does it launch?',
      })
      const turn = sent.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
      expect(bodies[0]).not.toContain('"name":"web_search"')
      expect(bodies[0]).toContain('cannot search the web')
    },
  )

  it('reserves work the owner asks for, once, through the first member to answer', async () => {
    const [first, second] = [await newAgentId(), await newAgentId()]
    await updateSettings(first, { systemPrompt: 'FIRST_MARKER' })
    await updateSettings(second, { systemPrompt: 'SECOND_MARKER' })
    const call = {
      name: 'schedule_task',
      arguments: {
        asked: 'Remind me about the form',
        instruction: 'Remind the owner to submit the form',
        schedule: { kind: 'once', delay_seconds: 3600 },
      },
    }
    const firstBodies: string[] = []
    let taskId = ''
    const secondBodies: string[] = []
    mockReplies(async (_input, init) => {
      const body = requestBody(init)
      if (body.includes('SECOND_MARKER')) {
        secondBodies.push(body)
        return textResponse('Nothing to add')
      }
      firstBodies.push(body)
      if (firstBodies.length === 1) return toolCallResponse(call, call)
      if (firstBodies.length === 3)
        return toolCallResponse({
          name: 'cancel_scheduled_task',
          arguments: { task_id: taskId, asked: 'drop that reminder' },
        })
      return textResponse('Done')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'reserve-create',
      name: 'Reserve Room',
      memberIds: [first, second],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'reserve-send',
      content: 'Remind me about the form in an hour',
      mentions: [first, second],
    })
    for (const turn of sent.turns)
      await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
    expect(toolOutputs(firstBodies[1] ?? '')[0]).toContain('nextRun')
    const { tasks } = await exports.default.scheduledTasks(first)
    expect(tasks).toMatchObject([
      { instruction: 'Remind the owner to submit the form', category: 'schedule', state: 'active' },
    ])
    expect(secondBodies[0]).not.toContain('"name":"schedule_task"')
    expect((await exports.default.scheduledTasks(second)).tasks).toEqual([])
    const alarm = await runInDurableObject(
      env.AGENTS.getByName(first),
      async (_instance, state) => await state.storage.getAlarm(),
    )
    expect(alarm).not.toBeNull()

    taskId = tasks[0]?.taskId ?? ''
    const cancel = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'reserve-cancel',
      content: 'Never mind, drop that reminder',
      mentions: [first],
    })
    const turn = cancel.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
    expect((await exports.default.scheduledTasks(first)).tasks).toMatchObject([
      { taskId, state: 'cancelled' },
    ])
    expect(firstBodies[2]).toContain(taskId)
  })

  it('saves each fact the owner asks to remember, a later message as newer evidence', async () => {
    const member = await newAgentId()
    const messages = [
      ['The meeting is on Wednesday'],
      ['The meeting is on Thursday', 'The fee is 500 yen'],
    ]
    let asked = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('Done')
      const facts = messages[asked]
      if (facts === undefined || body.includes('Asynchronous request only')) {
        return textResponse('I will remember')
      }
      asked += 1
      return toolCallResponse({
        name: 'remember',
        arguments: { asked: 'Remember', facts },
      })
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'remember-create',
      name: 'Memory Room',
      memberIds: [member],
    })
    for (const [index, facts] of messages.entries()) {
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: `remember-send-${index}`,
        content: `Remember: ${facts.join(', ')}`,
      })
      const turn = sent.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
    }
    const jobs = await runInDurableObject(
      env.AGENTS.getByName(MEMORY_AGENT_NAME),
      async (_instance, state) =>
        listAllMemoryJobs((await openLocalDb(state.storage)).sql)
          .map((row) => parseMemoryJob(JSON.parse(row.payloadJson)))
          .flatMap((job) => (job.kind === 'remember' && job.sourceAgentId === member ? [job] : []))
          .toSorted((left, right) => left.sourceEntries.to - right.sourceEntries.to),
    )
    const [first, ...later] = jobs
    expect(first?.content).toBe(messages[0]?.[0])
    expect(later.map((job) => job.content).toSorted()).toEqual(messages[1]?.toSorted())
    for (const job of later)
      expect(job.sourceEntries.to).toBeGreaterThan(first?.sourceEntries.to ?? Infinity)
    expect(new Set(jobs.map((job) => job.sourceWorkspaceId))).toEqual(
      new Set([workspace.workspaceId]),
    )
    using direct = await exports.default.snapshot(member)
    expect(direct.snapshot.messages).toEqual([])
  })

  it('saves only facts the current message asks for, at most five in one reply', async () => {
    const member = await newAgentId()
    const asked = 'Remember, all of this!'
    const calls = [
      { asked, facts: [] },
      { asked: 'Operator message (owner)', facts: ['unasked'] },
      { asked, facts: ['a', 'b', 'c'] },
      { asked, facts: ['d', 'e', 'f'] },
    ]
    let step = 0
    mockReplies(async () => {
      const call = calls[step++]
      return call === undefined
        ? textResponse('Saved some')
        : toolCallResponse({ name: 'remember', arguments: call })
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'remember-cap-create',
      name: 'Cap Room',
      memberIds: [member],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'remember-cap-send',
      content: 'Remember all of this.',
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
    const saved = await runInDurableObject(
      env.AGENTS.getByName(MEMORY_AGENT_NAME),
      async (_instance, state) =>
        listAllMemoryJobs((await openLocalDb(state.storage)).sql)
          .map((row) => parseMemoryJob(JSON.parse(row.payloadJson)))
          .flatMap((job) =>
            job.kind === 'remember' && job.sourceAgentId === member ? [job.content] : [],
          ),
    )
    expect(saved.toSorted()).toEqual(['a', 'b', 'c'])
  })

  it.each([1, 3])(
    'answers although the live view could not be cleared %i times',
    async (failures) => {
      const member = await newAgentId()
      mockReplies(async (_input, init) =>
        requestBody(init).includes('No matching memory.')
          ? textResponse('Nothing saved')
          : toolCallResponse({ name: 'memory_search', arguments: { query: 'launch' } }),
      )
      const resets = vi.spyOn(AgentObject.prototype, 'workspaceTurnReset')
      for (let count = 0; count < failures; count++) {
        resets.mockRejectedValueOnce(new Error('Network connection lost.'))
      }
      const workspace = await exports.default.createWorkspace({
        requestId: `reset-create-${failures}`,
        name: 'Reset Room',
        memberIds: [member],
      })
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: `reset-send-${failures}`,
        content: 'What do you know about the launch?',
      })
      const turn = sent.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
      expect(resets).toHaveBeenCalledTimes(Math.min(failures + 1, 3))
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(timeline.messages.at(-1)?.content).toBe('Nothing saved')
    },
  )

  it('makes no reservation once the owner stopped the reply', async () => {
    const member = await newAgentId()
    const replies = trackReplies()
    const held = Promise.withResolvers<Response>()
    mockReplies(async (input) => {
      const url = input instanceof Request ? input.url : input.toString()
      if (!url.startsWith('https://api.openai.com/')) return await held.promise
      return toolCallResponse(
        { name: 'web_fetch', arguments: { url: 'https://slow.example.org/' } },
        {
          name: 'schedule_task',
          arguments: {
            asked: 'x',
            instruction: 'Late',
            schedule: { kind: 'once', delay_seconds: 3600 },
          },
        },
      )
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'stop-reserve-create',
      name: 'Stopped Room',
      memberIds: [member],
    })
    vi.spyOn(AgentObject.prototype, 'workspaceTurnReset').mockImplementationOnce(async (turnId) => {
      await exports.default.stopWorkspace(workspace.workspaceId, { turnId })
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'stop-reserve-send',
      content: 'Read https://slow.example.org/ and remind me in an hour',
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await waitForTurn(workspace.workspaceId, turn.turnId, 'cancelled')
    held.resolve(new Response('late'))
    await replies.settled(0)
    expect((await exports.default.scheduledTasks(member)).tasks).toEqual([])
  })

  it.each(['schedule_task', 'list_scheduled_tasks'])(
    'does not offer reservations when the policy asks before %s',
    async (tool) => {
      const member = await newAgentId()
      await updateSettings(member, { toolPolicy: { [tool]: 'ask' } })
      const bodies: string[] = []
      mockReplies(async (_input, init) => {
        bodies.push(requestBody(init))
        return textResponse('Ask me in the direct chat')
      })
      const workspace = await exports.default.createWorkspace({
        requestId: `no-reserve-create-${tool}`,
        name: 'Careful Room',
        memberIds: [member],
      })
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: `no-reserve-send-${tool}`,
        content: 'Remind me tomorrow',
      })
      const turn = sent.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
      expect(bodies[0]).not.toContain('"name":"schedule_task"')
      expect(bodies[0]).toContain('make reservations or reminders')
    },
  )

  it('isolates DM and other room transcripts and honors denied lookup tools', async () => {
    const member = await newAgentId()
    await updateSettings(member, {
      systemPrompt: 'You are the isolation specialist.',
      toolPolicy: { memory_search: 'deny', skill_read: 'deny' },
    })
    await seedInstruction(member, 'Personal preference: concise.')
    await seedSkill(member)
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      bodies.push(requestBody(init))
      if (bodies.length === 1) return textResponse('DM answer')
      if (bodies.length === 2) return textResponse('Other room answer')
      return textResponse('Isolated answer')
    })
    await exports.default.sendMessage(member, {
      requestId: 'isolation-dm',
      content: 'DM_SECRET_TOKEN',
    })
    await waitForAnswer(member, 'isolation-dm')
    const other = await exports.default.createWorkspace({
      requestId: 'isolation-other-create',
      name: 'Other Room',
      memberIds: [member],
    })
    const otherSent = await exports.default.sendWorkspaceMessage(other.workspaceId, {
      requestId: 'isolation-other-send',
      content: 'OTHER_ROOM_SECRET',
    })
    const otherTurn = otherSent.turns[0]
    if (otherTurn === undefined) throw new Error('Missing other turn')
    await waitForTurn(other.workspaceId, otherTurn.turnId, 'completed')
    const workspace = await exports.default.createWorkspace({
      requestId: 'isolation-create',
      name: 'Isolated Room',
      memberIds: [member],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'isolation-send',
      content: 'Current room question',
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
    expect(bodies).toHaveLength(3)
    const body = bodies[2] ?? ''
    expect(body).toContain('You are the isolation specialist.')
    expect(body).toContain('Personal preference: concise.')
    expect(body).toContain('Current room question')
    expect(body).not.toContain('DM_SECRET_TOKEN')
    expect(body).not.toContain('OTHER_ROOM_SECRET')
    expect(body).not.toContain('"name":"memory_search"')
    expect(body).not.toContain('"name":"skill_read"')
    expect(body).not.toContain('Keep replies short and evidence based.')
    const dm = await exports.default.snapshot(member)
    expect(dm.snapshot.messages).toHaveLength(2)
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(timeline.messages.map((message) => message.content)).toEqual([
      'Current room question',
      'Isolated answer',
    ])
  })

  it('discards a late result after stop and publishes only the retried attempt', async () => {
    const member = await newAgentId()
    const replies = trackReplies()
    const first = deferredFetch()
    const signals: AbortSignal[] = []
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      const signal = init?.signal
      if (signal !== undefined && signal !== null) signals.push(signal)
      if (calls === 1) {
        first.entered.resolve()
        return await first.response.promise
      }
      return textResponse('Fresh answer')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'late-create',
      name: 'Late Room',
      memberIds: [member],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'late-send',
      content: 'Answer this',
      mentions: [member],
    })
    const firstTurn = sent.turns[0]
    if (firstTurn === undefined) throw new Error('Missing turn')
    await first.entered.promise
    await exports.default.stopWorkspace(workspace.workspaceId, { turnId: firstTurn.turnId })
    expect(signals[0]?.aborted).toBe(true)
    const retried = await exports.default.retryWorkspaceTurn(workspace.workspaceId, {
      requestId: 'late-retry',
      turnId: firstTurn.turnId,
    })
    await waitForTurn(workspace.workspaceId, retried.turn.turnId, 'completed')
    first.response.resolve(textResponse('Late answer'))
    await replies.settled(0)
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(timeline.messages.filter((message) => message.actor.kind === 'agent')).toMatchObject([
      { content: 'Fresh answer' },
    ])
    expect(timeline.turns.find((turn) => turn.turnId === firstTurn.turnId)?.state).toBe('cancelled')
  })

  it('drops a late result after member removal and rejoin', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const replies = trackReplies()
    const late = deferredFetch()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      late.entered.resolve()
      return await late.response.promise
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'remove-create',
      name: 'Remove Room',
      memberIds: [first, second],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'remove-send',
      content: 'Work before removal',
      mentions: [first],
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await late.entered.promise
    await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
      requestId: 'remove-first',
      memberIds: [second],
    })
    await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
      requestId: 'rejoin-first',
      memberIds: [first, second],
    })
    late.response.resolve(textResponse('Removed late'))
    await replies.settled(0)
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(timeline.turns.find((item) => item.turnId === turn.turnId)?.state).toBe('cancelled')
    expect(timeline.messages.filter((message) => message.actor.kind === 'agent')).toHaveLength(0)
  })

  it('aborts the running reply when the agent is paused', async () => {
    const agentId = await newAgentId()
    const entered = Promise.withResolvers<AbortSignal>()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (isMemoryAgentRequest(requestBody(init))) return textResponse('')
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
      if (!signal) throw new Error('Missing provider signal')
      entered.resolve(signal)
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'pause-abort-create',
      name: 'Pause Room',
      memberIds: [agentId],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'pause-abort-send',
      content: 'Work now',
      mentions: [agentId],
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    const signal = await entered.promise
    await exports.default.pauseAgent(agentId)
    expect(signal.aborted).toBe(true)
    await waitForTurn(workspace.workspaceId, turn.turnId, 'failed')
  })

  it('tries again by itself when the provider is briefly overloaded', async () => {
    const agentId = await newAgentId()
    let calls = 0
    mockReplies(async () => {
      calls += 1
      return calls === 1 ? new Response('overloaded', { status: 503 }) : textResponse('Recovered')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'overloaded-create',
      name: 'Overloaded Room',
      memberIds: [agentId],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'overloaded-send',
      content: 'Work now',
      mentions: [agentId],
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(timeline.messages.at(-1)).toMatchObject({ content: 'Recovered' })
    expect(timeline.turns).toHaveLength(1)
    expect(calls).toBe(2)
  })

  it('fails the turn when usage cannot be stored', async () => {
    const agentId = await newAgentId()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('Unrecorded'))
    const workspace = await exports.default.createWorkspace({
      requestId: 'usage-failure-create',
      name: 'Usage Room',
      memberIds: [agentId],
    })
    await runInDurableObject(env.AGENTS.getByName(agentId), async (_instance, state) => {
      await openLocalDb(state.storage)
      state.storage.sql.exec(
        "CREATE TRIGGER refuse_usage BEFORE INSERT ON kodama_usage BEGIN SELECT RAISE(ABORT, 'refused'); END",
      )
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'usage-failure-send',
      content: 'Work now',
      mentions: [agentId],
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await waitForTurn(workspace.workspaceId, turn.turnId, 'failed')
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(timeline.messages).toHaveLength(1)
  })

  it('drops a late result after agent pause and archive', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const replies = trackReplies()
    const paused = deferredFetch()
    const archived = deferredFetch()
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      if (calls === 1) {
        paused.entered.resolve()
        return await paused.response.promise
      }
      archived.entered.resolve()
      return await archived.response.promise
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'cancel-create',
      name: 'Cancel Room',
      memberIds: [first, second],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'cancel-send',
      content: 'Work now',
      mentions: [first],
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await paused.entered.promise
    await updateAgentStatus(management, { agentId: first, status: 'paused' })
    paused.response.resolve(textResponse('Should not publish'))
    await replies.settled(0)
    await waitForTurn(workspace.workspaceId, turn.turnId, 'failed')
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(timeline.messages.filter((message) => message.actor.kind === 'agent')).toHaveLength(0)

    await updateAgentStatus(management, { agentId: second, status: 'active' })
    const sent2 = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'cancel-send-2',
      content: 'Archive work',
      mentions: [second],
    })
    const turn2 = sent2.turns[0]
    if (turn2 === undefined) throw new Error('Missing second turn')
    await archived.entered.promise
    await exports.default.archiveWorkspace(workspace.workspaceId, { requestId: 'cancel-archive' })
    archived.response.resolve(textResponse('Archived late'))
    await replies.settled(1)
    const archivedTimeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(archivedTimeline.turns.find((item) => item.turnId === turn2.turnId)?.state).toBe(
      'cancelled',
    )
    expect(
      archivedTimeline.messages.filter((message) => message.actor.kind === 'agent'),
    ).toHaveLength(0)
  })

  it('does not call the provider when a turn is no longer running', async () => {
    const member = await newAgentId()
    const held = Promise.withResolvers<string>()
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      return textResponse(await held.promise)
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'inactive-turn-create',
      name: 'Inactive Turn Room',
      memberIds: [member],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'inactive-turn-send',
      content: 'Work',
      mentions: [member],
    })
    const turn = sent.turns[0]
    if (turn === undefined) throw new Error('Missing turn')
    await expect.poll(() => calls, { timeout: 10_000 }).toBe(1)
    await exports.default.stopWorkspace(workspace.workspaceId, { turnId: turn.turnId })
    const response = await env.AGENTS.getByName(member).workspaceReply({
      workspaceId: workspace.workspaceId,
      turnId: turn.turnId,
      messageId: turn.messageId,
      messageSeq: 1,
      workspaceName: workspace.name,
      instructions: '',
      actorKind: 'operator',
      messages: [{ role: 'user', content: 'Late' }],
    })
    expect(response.stopReason).toBe('aborted')
    expect(calls).toBe(1)
    held.resolve('Late')
  })

  it('fails interrupted running turns on eviction without re-billing and reprojects', async () => {
    const member = await newAgentId()
    const calls = vi.fn()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls()
      return textResponse('Unexpected')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'recover-turn-create',
      name: 'Recover Turn Room',
      memberIds: [member],
    })
    const turnId = await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        const sent = sendWorkspaceMessage(local, {
          requestId: 'recover-turn-send',
          messageId: uuidv7(),
          payloadHash: 'recover',
          content: 'Work',
          mentions: [member],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [member],
          createdAt: Date.now(),
        })
        const turn = sent.turns[0]
        if (turn === undefined) throw new Error('Missing turn')
        startWorkspaceTurn(local, turn.turnId, Date.now())
        applyWorkspaceTurnDelta(local, turn.turnId, 'partial', 0, 'partial')
        return turn.turnId
      },
    )
    await evictDurableObject(env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)))
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
    const failedTurn = timeline.turns.find((item) => item.turnId === turnId)
    expect(failedTurn).toMatchObject({
      state: 'failed',
      error: 'workspace_turn_interrupted',
    })
    expect(failedTurn?.partialText).toBeUndefined()
    expect(calls).not.toHaveBeenCalled()
    const listed = await exports.default.listWorkspaces()
    expect(listed.find((item) => item.workspaceId === workspace.workspaceId)?.working).toBe(false)
  })

  it('runs turns for the same member in order with prior replies in context', async () => {
    const member = await newAgentId()
    const first = Promise.withResolvers<string>()
    const bodies: string[] = []
    let startedBeforeFirstFinished = false
    let firstResolved = false
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      bodies.push(requestBody(init))
      if (bodies.length === 1) return textResponse(await first.promise)
      if (!firstResolved) startedBeforeFirstFinished = true
      return textResponse('Second answer')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'ordered-create',
      name: 'Ordered Room',
      memberIds: [member],
    })
    const send1 = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'ordered-send-1',
      content: 'First question',
      mentions: [member],
    })
    const turn1 = send1.turns[0]
    if (turn1 === undefined) throw new Error('Missing first turn')
    await expect.poll(() => bodies.length, { timeout: 10_000 }).toBe(1)
    const send2 = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'ordered-send-2',
      content: 'Second question',
      mentions: [member],
    })
    const turn2 = send2.turns[0]
    if (turn2 === undefined) throw new Error('Missing second turn')
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(bodies).toHaveLength(1)
    firstResolved = true
    first.resolve('First answer')
    await waitForTurn(workspace.workspaceId, turn1.turnId, 'completed')
    await waitForTurn(workspace.workspaceId, turn2.turnId, 'completed')
    expect(startedBeforeFirstFinished).toBe(false)
    expect(bodies).toHaveLength(2)
    expect(bodies[1]).toContain('First answer')
    expect(bodies[1]).toContain('Second question')
  })

  it('counts historical handoff summaries inside the 16k transcript budget', async () => {
    const member = await newAgentId()
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      bodies.push(requestText)
      return textResponse('Summary-aware reply')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'summary-budget-create',
      name: 'Summary Budget Room',
      memberIds: [member],
    })
    await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        for (let index = 0; index < 39; index++) {
          sendWorkspaceMessage(local, {
            requestId: `summary-history-${index}`,
            messageId: uuidv7(),
            payloadHash: `summary-history-${index}`,
            content: `HISTORY_${index}`,
            context: `SUMMARY_${index}_${'S'.repeat(520)}`,
            mentions: [],
            everyone: false,
            silence: true,
            replyToMessageId: null,
            targetAgentIds: [],
            createdAt: Date.now() + index,
          })
        }
      },
    )
    await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'summary-trigger',
      content: 'CURRENT_TRIGGER_MESSAGE',
      context: 'CURRENT_TRIGGER_CONTEXT',
      mentions: [member],
    })
    await expect.poll(() => bodies.length, { timeout: 15_000 }).toBe(1)
    const body = bodies[0] ?? ''
    expect(body).toContain('CURRENT_TRIGGER_MESSAGE')
    expect(body).toContain('CURRENT_TRIGGER_CONTEXT')
    expect(body).toContain('HISTORY_38')
    expect(body).not.toContain('HISTORY_0')
    const parsed: unknown = JSON.parse(body)
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('input' in parsed) ||
      !Array.isArray(parsed.input)
    ) {
      throw new Error('Missing model input')
    }
    let userCharacters = 0
    for (const item of parsed.input) {
      if (typeof item !== 'object' || item === null) continue
      if (
        'role' in item &&
        item.role === 'user' &&
        'content' in item &&
        typeof item.content === 'string'
      ) {
        userCharacters += item.content.length
      }
    }
    expect(userCharacters).toBeLessThanOrEqual(16_000)
  })

  const triggers = ['Trigger question that must stay visible.', `Yes${'!'.repeat(30)}`]
  it.each(triggers)('keeps the primary excerpt for a routed %s', async (question) => {
    const first = await newAgentId()
    const second = await newAgentId()
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      bodies.push(requestBody(init))
      if (bodies.length === 1) {
        return textResponse(JSON.stringify({ primaryAgentId: first, optionalAgentId: second }))
      }
      if (bodies.length === 2) return textResponse(`PRIMARY_ANSWER_START${'x'.repeat(18_000)}`)
      return textResponse('Optional answer')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'Trigger Retain Room',
      memberIds: [first, second],
    })
    await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        sendWorkspaceMessage(local, {
          requestId: 'trigger-retain-older',
          messageId: uuidv7(),
          payloadHash: 'older',
          content: 'OLDER_MESSAGE_SHOULD_NOT_APPEAR',
          mentions: [],
          everyone: false,
          silence: true,
          replyToMessageId: null,
          targetAgentIds: [],
          createdAt: Date.now(),
        })
      },
    )
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'trigger-retain-send',
      content: question,
    })
    expect(sent.routing).toBe(true)
    await expect.poll(() => bodies.length, { timeout: 15_000 }).toBe(3)
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
    expect(timeline.turns.every((turn) => turn.state === 'completed')).toBe(true)
    expect(bodies[2]).toContain(question)
    expect(bodies[2]).toContain('Primary answer excerpt')
    expect(bodies[2]).toContain('PRIMARY_ANSWER_START')
    expect(bodies[2]).not.toContain('x'.repeat(5_000))
    expect(bodies[2]).not.toContain('OLDER_MESSAGE_SHOULD_NOT_APPEAR')
  })

  it('shows both ends of a long question to the selector and a bounded primary excerpt to the contributor', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    await updateSettings(second, { systemPrompt: 'OPTIONAL_AGENT_MARKER' })
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      bodies.push(requestText)
      if (bodies.length === 1) {
        return textResponse(JSON.stringify({ primaryAgentId: first, optionalAgentId: second }))
      }
      if (bodies.length === 2) return textResponse(`PRIMARY_ANSWER_START${'x'.repeat(18_000)}`)
      return textResponse('Optional answer')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'trigger-long-question-create',
      name: 'Long Question Room',
      memberIds: [first, second],
    })
    const question = `LONG_QUESTION_START${'q'.repeat(8_000)}LONG_QUESTION_END`
    await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'trigger-long-question-send',
      content: question,
    })
    await expect.poll(() => bodies.length, { timeout: 15_000 }).toBe(3)
    await expect
      .poll(
        async () => {
          const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, {
            limit: 50,
          })
          return (
            timeline.turns.length === 2 &&
            timeline.turns.every((turn) => turn.state === 'completed') &&
            timeline.messages.some((message) => message.content.includes('PRIMARY_ANSWER_START')) &&
            timeline.messages.some((message) => message.content === 'Optional answer')
          )
        },
        { timeout: 15_000 },
      )
      .toBe(true)
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
    expect(timeline.turns.map((turn) => turn.agentId).toSorted()).toEqual(
      [first, second].toSorted(),
    )
    expect(bodies).toHaveLength(3)
    expect(bodies[1]).toContain('LONG_QUESTION_START')
    expect(bodies[2]).toContain('OPTIONAL_AGENT_MARKER')
    expect(bodies[0]).toContain('LONG_QUESTION_START')
    expect(bodies[0]).toContain('LONG_QUESTION_END')
    expect(bodies[0]).not.toContain('q'.repeat(4_000))
    expect(bodies[2]).toContain('LONG_QUESTION_START')
    expect(bodies[2]).toContain('LONG_QUESTION_END')
    expect(bodies[2]).toContain('Primary answer excerpt')
    expect(bodies[2]).toContain('PRIMARY_ANSWER_START')
    expect(bodies[2]).not.toContain('x'.repeat(5_000))
  })

  it('includes the separate optional primary excerpt when the trigger fills the transcript budget', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    await updateSettings(second, { systemPrompt: 'OPTIONAL_AGENT_MARKER' })
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      bodies.push(requestText)
      if (bodies.length === 1) {
        return textResponse(JSON.stringify({ primaryAgentId: first, optionalAgentId: second }))
      }
      if (bodies.length === 2) return textResponse(`PRIMARY_ANSWER_START${'x'.repeat(18_000)}`)
      return textResponse('Optional answer')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'trigger-full-question-create',
      name: 'Full Question Room',
      memberIds: [first, second],
    })
    const question = `${'q'.repeat(15_985)}FULLQUESTIONEND`
    expect(question).toHaveLength(16_000)
    await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'trigger-full-question-send',
      content: question,
    })
    await expect.poll(() => bodies.length, { timeout: 15_000 }).toBe(3)
    await expect
      .poll(
        async () => {
          const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, {
            limit: 50,
          })
          return (
            timeline.turns.length === 2 &&
            timeline.turns.every((turn) => turn.state === 'completed') &&
            timeline.messages.some((message) => message.content.includes('PRIMARY_ANSWER_START')) &&
            timeline.messages.some((message) => message.content === 'Optional answer')
          )
        },
        { timeout: 15_000 },
      )
      .toBe(true)
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
    expect(timeline.turns.map((turn) => turn.agentId).toSorted()).toEqual(
      [first, second].toSorted(),
    )
    expect(bodies).toHaveLength(3)
    expect(bodies[1]).toContain('FULLQUESTIONEND')
    expect(bodies[2]).toContain('OPTIONAL_AGENT_MARKER')
    expect(bodies[2]).toContain('FULLQUESTIONEND')
    expect(bodies[2]).toContain('Primary answer excerpt')
    expect(bodies[2]).toContain('PRIMARY_ANSWER_START')
    expect(bodies[2]).not.toContain('x'.repeat(5_000))
  })
})
