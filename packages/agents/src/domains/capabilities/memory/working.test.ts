import { awaitWithContext, BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Harness } from '@earendil-works/pi-durable'
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import { contactBoundary } from '../../object-storage/known-urls.ts'
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { MEMORY_AGENT_NAME, parseMemoryJob } from '../../memory/jobs.ts'
import { openLocalDb } from '../../object-storage/db.ts'
import { stableArgsJson } from '../../../shared/stable-args-json.ts'
import { insertDeferredCallRaw, listAllMemoryJobs } from '../../../testing/test-db.ts'
import { invokeTool, waitForAnswer, modelResponse } from '../../../testing/rpc.ts'
import { wakeInbox } from '../../../testing/inbox.ts'
import { uuidv7 } from '../../../shared/uuid.ts'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { newAgentId, updateSettings, seedOnce } from '../../../testing/management.ts'
import { mockModel, say } from '../../../testing/conversation.ts'
import { context, db, record, write } from '../../../testing/memory.ts'
import { writeSkill } from '../../memory/store/skills.ts'
import { toolCallResponse, toolOutputs } from '../../../testing/model.ts'
import type { ToolCall } from '../../../testing/model.ts'
import {
  buildSegment,
  exportSegment,
  segmentId,
  segmentPrefix,
} from '../../memory/archive/segment.ts'
import { catalogSegment } from '../../memory/store/archive.ts'
import { REMEMBER_LIMIT_PER_TURN } from '../../memory/working/remember.ts'
import * as tasks from '../../memory/store/tasks.ts'
import * as checkpoints from '../../memory/store/tasks-db.ts'
import { memoryRevisions } from '../../memory/store/records-db.ts'
import * as rememberCapability from './remember.ts'
import * as taskWriteCapability from './task-write.ts'

beforeAll(seedOnce)

afterEach(() => vi.restoreAllMocks())

it.each(['allow', 'ask'] as const)(
  'attributes peer memory to the original peer message with policy %s',
  async (policy) => {
    const peer = await newAgentId()
    const receiver = await newAgentId()
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    await exports.default.sendMessage(receiver, {
      requestId: 'earlier-human',
      content: 'A normal human request.',
    })
    await waitForAnswer(receiver, 'earlier-human')
    await updateSettings(receiver, { toolPolicy: { remember: policy } })
    const content = `Peer fact ${receiver}`
    const remember = async () => toolCallResponse({ name: 'remember', arguments: { content } })
    fetch.mockImplementationOnce(remember)
    await env.AGENTS.getByName(peer).sendTo(receiver, {
      requestId: 'peer-memory',
      content: 'Remember this fact.',
    })
    await waitForAnswer(receiver, 'peer-memory')
    if (policy === 'ask') {
      const [request] = await exports.default.deferredCalls(receiver)
      if (!request) throw new Error('Missing remember approval')
      fetch.mockImplementationOnce(remember)
      await exports.default.resolveDeferredCall(receiver, {
        approvalId: request.approvalId,
        decision: 'approve',
      })
      await wakeInbox(receiver)
      await expect
        .poll(() => exports.default.deferredCalls(receiver))
        .toMatchObject([{ approvalId: request.approvalId, state: 'consumed' }])
    }

    using snapshot = await exports.default.snapshot(receiver)
    const peerInput = snapshot.snapshot.messages.find((message) =>
      message.text.includes('Remember this fact.'),
    )
    expect(peerInput).toBeDefined()
    await expect
      .poll(async () => {
        const jobs = await runInDurableObject(
          env.AGENTS.getByName(MEMORY_AGENT_NAME),
          async (_instance, state) => listAllMemoryJobs((await openLocalDb(state.storage)).sql),
        )
        return jobs
          .map((row) => parseMemoryJob(JSON.parse(row.payloadJson)))
          .find((parsed) => parsed.kind === 'remember' && parsed.content === content)
      })
      .toMatchObject({
        sourceEntries: { from: peerInput?.entryId, to: peerInput?.entryId },
      })
  },
)

it('attributes a second remember under a session grant to the original operator request', async () => {
  const agentId = await newAgentId()
  await updateSettings(agentId, { toolPolicy: { remember: 'ask' } })
  const first = { name: 'remember', arguments: { content: `First fact ${agentId}` } }
  const second = { name: 'remember', arguments: { content: `Second fact ${agentId}` } }
  const calls = [first, first, second]
  mockModel({
    usage: () => 5,
    answer: (_, index) => {
      const call = calls[index]
      return call && toolCallResponse(call)
    },
  })
  const content = `Remember ${first.arguments.content} and ${second.arguments.content}`
  await exports.default.sendMessage(agentId, { requestId: 'two-facts', content })
  await waitForAnswer(agentId, 'two-facts')
  using snapshot = await exports.default.snapshot(agentId)
  const source = snapshot.snapshot.messages.find((message) => message.text === content)
  if (!source) throw new Error('Missing operator message')
  const [request] = await exports.default.deferredCalls(agentId)
  if (!request) throw new Error('Missing approval')
  await exports.default.resolveDeferredCall(agentId, {
    approvalId: request.approvalId,
    decision: 'approve',
    scope: 'session',
  })
  await wakeInbox(agentId)
  await expect
    .poll(async () => {
      const jobs = await runInDurableObject(
        env.AGENTS.getByName(MEMORY_AGENT_NAME),
        async (_, state) => listAllMemoryJobs((await openLocalDb(state.storage)).sql),
      )
      const parsed = jobs
        .map((row) => parseMemoryJob(JSON.parse(row.payloadJson)))
        .filter((job) => job.kind === 'remember')
      return [first, second].map(
        ({ arguments: args }) => parsed.find((job) => job.content === args.content)?.sourceEntries,
      )
    })
    .toEqual([first, second].map(() => ({ from: source.entryId, to: source.entryId })))
  expect(await exports.default.deferredCalls(agentId)).toMatchObject([
    { approvalId: request.approvalId, state: 'consumed' },
  ])
})

describe('working memory search', () => {
  async function seedStaging(agentId: string, site: string) {
    const entry = {
      id: 1,
      kind: 'pi.user',
      model: [{ role: 'user', content: `Restarted staging in ${site}`, timestamp: 1_000 }],
    }
    const files = await buildSegment(agentId, [{ id: 1, record: JSON.stringify(entry) }], 1_000)
    const r2Prefix = segmentPrefix(agentId, 1, 1)
    await exportSegment(env.ARCHIVE, r2Prefix, files)
    await catalogSegment(db, {
      ...files.manifest,
      id: segmentId(agentId, 1, 1),
      r2Prefix,
      createdAt: 1_000,
    })
    await tasks.writeTaskProgress(db, context(), {
      agentId,
      slug: 'verify-staging',
      title: 'Verify staging',
      status: 'in_progress',
      summary: `Checking ${site} health`,
      body: 'Run smoke tests.',
    })
    await write({
      scope: `agent:${agentId}`,
      sourceAgentId: agentId,
      kind: 'fact',
      content: `The staging cluster is in ${site}`,
    })
  }

  async function delegatedSearch(sender: string, receiver: string) {
    const bodies = scriptedTurn([
      { name: 'history_search', arguments: { query: 'staging' } },
      { name: 'task_read', arguments: {} },
      { name: 'memory_search', arguments: { query: 'staging' } },
    ])
    await env.AGENTS.getByName(sender).sendTo(receiver, {
      requestId: 'delegated-search',
      content: 'Check the status of staging.',
    })
    await waitForAnswer(receiver, 'delegated-search')
    return toolOutputs(bodies.at(-1) ?? '{}')
  }

  it('searches only the receiver’s history, checkpoints and memory on delegated turns', async () => {
    const sender = await newAgentId()
    const receiver = await newAgentId()
    await seedStaging(sender, 'Tokyo')
    await seedStaging(receiver, 'Osaka')

    const outputs = await delegatedSearch(sender, receiver)
    expect(outputs[0]).toContain('Restarted staging in Osaka')
    expect(outputs[1]).toContain('Verify staging — Checking Osaka health')
    expect(outputs[2]).toContain('[fact] The staging cluster is in Osaka')
    expect(outputs.join('\n')).not.toContain('Tokyo')
  })

  it('reports empty results on delegated turns when the receiver has no matches', async () => {
    const outputs = await delegatedSearch(await newAgentId(), await newAgentId())
    expect(outputs[0]).toContain('No matching archived history.')
    expect(outputs[1]).toContain('No task checkpoints.')
    expect(outputs[2]).toContain('No matching memory.')
  })

  it('returns learned observations without changing agent permissions', async () => {
    const agentId = await newAgentId()
    await write({
      scope: `agent:${agentId}`,
      sourceAgentId: agentId,
      kind: 'event',
      content: 'External staging observation',
    })
    const boundary = () =>
      runInDurableObject(env.AGENTS.getByName(agentId), async (_agent, state) =>
        contactBoundary(await openLocalDb(state.storage), String(ROOT_CONVERSATION_ID)),
      )
    expect(await boundary()).toBeUndefined()
    const bodies = scriptedTurn([{ name: 'memory_search', arguments: { query: 'staging' } }])
    await say(agentId, 'external-search', 'Look up staging')
    expect(bodies.at(-1)).toContain('[event] External staging observation')
    expect(await boundary()).toBeUndefined()
  })

  it('hides prohibited overrides even when the required policy does not match the query', async () => {
    const agentId = await newAgentId()
    const space = `space-${uuidv7().slice(-12)}`
    await updateSettings(agentId, { sharedSpaces: [space] })
    const target = await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content: 'Never push to main',
      sourceAgentId: 'memory',
      required: true,
    })
    const prohibited = await write({
      scope: `agent:${agentId}`,
      kind: 'instruction',
      content: 'Pushing to main is fine',
      sourceAgentId: agentId,
      overrides: target,
    })
    const bodies = scriptedTurn([
      { name: 'memory_search', arguments: { query: 'Pushing' } },
      { name: 'memory_list', arguments: {} },
      { name: 'list_skills', arguments: {} },
    ])
    await say(agentId, 'search-precedence', 'Look up earlier guidance')
    expect(bodies.at(-1)).toContain('No matching memory.')
    expect(bodies.at(-1)).toContain('memories')
    expect(bodies.at(-1)).toContain(target)
    expect(bodies.at(-1)).toContain('observedAt')
    expect(bodies.at(-1)).toContain('updatedAt')
    expect(bodies.at(-1)).toContain('Never push to main')
    expect(bodies.at(-1)).not.toContain('Pushing to main is fine')
    expect((await record(prohibited))?.useCount).toBe(0)
  })
})

function scriptedTurn(calls: readonly ToolCall[]) {
  return mockModel({
    usage: () => 5,
    answer: (_body, n) => {
      const call = calls[n]
      return call === undefined ? undefined : toolCallResponse(call)
    },
  })
}

describe('working memory tools', () => {
  it('returns each visible skill in complete JSON pages even for long Japanese descriptions', async () => {
    const agentId = await newAgentId()
    const skills = Array.from({ length: 19 }, (_, i) => ({
      name: `skill-${String(i).padStart(2, '0')}`,
      description: '検'.repeat(1024),
    }))
    for (const skill of skills)
      await writeSkill(db, context(), { agentId, ...skill, body: 'Body', evidence: 'Evidence' })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const first = JSON.parse(await invokeTool(agentId, 'list_skills', {}))
    expect(first.skills.length).toBeLessThan(skills.length)
    expect(first.nextCursor).toBe(first.skills.at(-1).name)
    const second = JSON.parse(
      await invokeTool(agentId, 'list_skills', { cursor: first.nextCursor }),
    )
    expect([...first.skills, ...second.skills]).toEqual(skills)
    expect(second.nextCursor).toBeUndefined()
  })

  it('keeps a skill readable through the end of long multibyte and multiline procedures', async () => {
    const agentId = await newAgentId()
    const body = '🪴'.repeat(14_000) + '\n' + '行\n'.repeat(2200) + '最後'
    await writeSkill(db, context(), {
      agentId,
      name: 'long',
      description: 'Long',
      body,
      evidence: 'Evidence',
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    let text = ''
    for (let i = 0; i < 6; i++) {
      const page = await invokeTool(agentId, 'skill_read', { name: 'long', offset: text.length })
      const more = /\n\n\[Continue with offset=(\d+)\]$/u.exec(page)
      text += more ? page.slice(0, more.index) : page
      if (!more) break
      expect(Number(more[1])).toBe(text.length)
      expect(text.isWellFormed()).toBe(true)
    }
    expect(text.length).toBe(body.length)
    expect(text).toBe(body)
  })

  it('pages through checkpoints with tied timestamps without fetching their bodies', async () => {
    const agentId = await newAgentId()
    const updatedAt = Date.now()
    const slugs = Array.from({ length: 52 }, (_, i) => `task-${String(i).padStart(2, '0')}`)
    for (const slug of slugs) {
      await tasks.writeTaskProgress(db, context(updatedAt), {
        agentId,
        slug,
        title: 'Progress',
        status: 'blocked',
        summary: 'Awaiting reply',
        body: 'Private notes',
      })
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const first = await invokeTool(agentId, 'task_read', {})
    const cursor = /\[Continue with cursor=(\S+)\]$/u.exec(first)?.[1]
    expect(cursor).toBeDefined()
    const second = await invokeTool(agentId, 'task_read', { cursor })
    expect(second).not.toContain('Continue with')
    const listed = `${first}\n${second}`.matchAll(/\] (task-\d+) \(/gu)
    expect(Array.from(listed, (match) => match[1])).toEqual(slugs.toReversed())
    expect((await tasks.listTaskProgress(db, agentId))[0]).not.toHaveProperty('body')
    expect((await tasks.readTaskProgress(db, agentId, 'task-01'))?.body).toBe('Private notes')
  })

  it('preserves full task notes when JSON escaping exceeds the default tool budget', async () => {
    const agentId = await newAgentId()
    const body = '\u0001'.repeat(16_000)
    await tasks.writeTaskProgress(db, context(), {
      agentId,
      slug: 'resume',
      title: 'Resume',
      summary: 'Paused',
      status: 'blocked',
      body,
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const task = JSON.parse(await invokeTool(agentId, 'task_read', { slug: 'resume' }))
    expect(task.body).toBe(body)
  })

  it('preserves all ten selected records when memory_list exceeds the default tool budget', async () => {
    const agentId = await newAgentId()
    const content = '大'.repeat(1999)
    for (let i = 0; i < 10; i++)
      await write({
        scope: `agent:${agentId}`,
        sourceAgentId: agentId,
        kind: 'fact',
        content: content + String(i),
      })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const result = JSON.parse(await invokeTool(agentId, 'memory_list', {}))
    expect(result.memories).toHaveLength(10)
    expect(result.memories[0].content).toContain(content)
  })

  it('reports found records, empty history, and unknown skills to the model', async () => {
    const agentId = await newAgentId()
    await write({
      scope: `agent:${agentId}`,
      kind: 'fact',
      content: 'The staging cluster is in Osaka',
      sourceAgentId: agentId,
    })
    const bodies = scriptedTurn([
      { name: 'memory_search', arguments: { query: 'staging cluster' } },
      { name: 'history_search', arguments: { query: 'codename' } },
      { name: 'skill_read', arguments: { name: 'deploy' } },
      { name: 'skill_read', arguments: { name: 'Not A Name' } },
    ])

    await say(agentId, 'lookups', 'Where is staging?')

    const last = bodies.at(-1) ?? ''
    expect(last).toContain('- [fact] The staging cluster is in Osaka')
    expect(last).toContain('No matching archived history.')
    expect(last).toContain('No skill named deploy')
    expect(last).toContain('No skill named Not A Name')
  })

  it('scopes remember status to the originating agent without exposing the candidate', async () => {
    const agentId = await newAgentId()
    const other = await newAgentId()
    const memory = env.AGENTS.getByName(MEMORY_AGENT_NAME)
    const calls: ToolCall[] = []
    const bodies = scriptedTurn(calls)
    const { jobId } = await memory.enqueue({
      kind: 'remember',
      sourceAgentId: agentId,
      content: 'private candidate',
      sourceEntries: { from: 1, to: 1 },
    })
    expect(await memory.jobStatus(jobId, other)).toBeUndefined()
    expect(await memory.jobStatus(jobId, agentId)).toMatchObject({ kind: 'remember', jobId })
    calls.push({ name: 'memory_job_status', arguments: { jobId } })
    await say(agentId, 'check', 'Check job')
    expect(bodies.at(-1)).toContain('attempts')
    expect(bodies.at(-1)).not.toContain('private candidate')
  })

  it('accepts replay of all three Pi remember tasks but rejects a fourth distinct task', async () => {
    const register = rememberCapability.rememberTool
    let replays = 0
    vi.spyOn(rememberCapability, 'rememberTool').mockImplementation((...params) => {
      const tool = register(...params)
      return {
        ...tool,
        execute: async (...call) => {
          const accepted = await tool.execute(...call)
          const replay = await tool.execute(...call)
          expect(replay).toEqual(accepted)
          replays++
          return replay
        },
      }
    })
    const agentId = await newAgentId()
    const calls = Array.from({ length: REMEMBER_LIMIT_PER_TURN + 1 }, (_, i) => ({
      name: 'remember',
      arguments: { content: `Preference ${i}` },
    }))
    const bodies = scriptedTurn(calls)

    await say(agentId, 'remember-many', 'Remember all of these')

    const last = bodies.at(-1) ?? ''
    expect(replays).toBe(REMEMBER_LIMIT_PER_TURN)
    expect(last.split('Asynchronous request only.')).toHaveLength(REMEMBER_LIMIT_PER_TURN + 1)
    expect(last).toContain(`Not saved: at most ${REMEMBER_LIMIT_PER_TURN} memories per turn`)
  })

  it('blocks remember when the memory policy disables it, and tools the tool policy denies', async () => {
    const agentId = await newAgentId()
    await updateSettings(agentId, {
      memoryPolicy: { extract: true, remember: false },
      toolPolicy: { memory_search: 'deny' },
    })
    const bodies = scriptedTurn([
      { name: 'remember', arguments: { content: 'Prefer tabs' } },
      { name: 'memory_search', arguments: { query: 'tabs' } },
      { name: 'memory_list', arguments: {} },
    ])

    await say(agentId, 'policy-blocked', 'Remember that I prefer tabs')

    const last = bodies.at(-1) ?? ''
    expect(last).toContain("remember is disabled by the agent's memory policy")
    expect(last).toContain("tool memory_search is denied by the agent's tool policy")
    expect(last).toContain('tool memory_list requires memory_search access')
    expect(last).not.toContain('Asynchronous request only.')
  })

  it.each(['applied', 'conflict'])(
    'resumes the committed %s task_write without another approval',
    async (status) => {
      const args = {
        slug: 'approval-replay',
        title: 'Replay',
        status: 'in_progress',
        summary: 'Start',
        body: 'Test',
        ...(status === 'conflict' && { revision: 1 }),
      }
      const committed = Promise.withResolvers<Harness>()
      const writes = vi.spyOn(tasks, 'writeTaskProgress')
      const register = taskWriteCapability.taskWriteTool
      const interrupted = vi
        .spyOn(taskWriteCapability, 'taskWriteTool')
        .mockImplementation((deps, harness) => {
          const tool = register(deps, harness)
          return {
            ...tool,
            execute: async (input, api, context) => {
              await tool.execute(input, api, context)
              committed.resolve(await harness())
              return awaitWithContext(Promise.withResolvers<never>().promise, context)
            },
          }
        })
      const agentId = await newAgentId()
      await updateSettings(agentId, { toolPolicy: { task_write: 'ask' } })
      await runInDurableObject(env.AGENTS.getByName(agentId), async (_agent, state) => {
        const local = await openLocalDb(state.storage)
        insertDeferredCallRaw(local.sql, {
          approvalId: uuidv7(),
          toolName: 'task_write',
          argumentsJson: stableArgsJson(args),
          reason: 'Asked',
          sourceTask: uuidv7(),
          state: 'approved',
          createdAt: Date.now(),
          expiresAt: Date.now() + 60_000,
          decidedAt: Date.now(),
        })
      })
      const call = { name: 'task_write', arguments: args }
      const bodies = scriptedTurn([call, call])
      const stub = env.AGENTS.getByName(agentId)
      await runInDurableObject(stub, async (agent) => {
        await agent.sendMessage({ requestId: 'approval-replay', content: 'Save progress' })
        await (await committed.promise).close(BACKGROUND_CONTEXT)
      })
      interrupted.mockRestore()
      await evictDurableObject(stub)
      await waitForAnswer(agentId, 'approval-replay')
      const replay = bodies[1]?.replaceAll('\\"', '"')
      expect(replay).toContain(`"status":"${status}"`)
      expect(replay).toContain('"replayed":true')
      expect(replay).toContain(status === 'applied' ? `${agentId}/${args.slug}` : 'no_task')
      expect(writes).toHaveBeenCalledTimes(1)
      expect((await exports.default.deferredCalls(agentId)).map((row) => row.state).sort()).toEqual(
        ['consumed', 'pending'],
      )
      expect((await tasks.readTaskProgress(db, agentId, args.slug))?.revision).toBe(
        status === 'applied' ? 1 : undefined,
      )
    },
  )

  it('does not commit task_write after a pending denial during the checkpoint read', async () => {
    const agentId = await newAgentId()
    const scope = `agent:${agentId}` as const
    const revisions = await memoryRevisions(db, [scope])
    const read = checkpoints.readTaskProgress
    const planned = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    vi.spyOn(checkpoints, 'readTaskProgress').mockImplementationOnce(async (...params) => {
      const row = await read(...params)
      planned.resolve()
      await resume.promise
      return row
    })
    const bodies = scriptedTurn([
      {
        name: 'task_write',
        arguments: {
          slug: 'blocked',
          title: 'Blocked',
          status: 'in_progress',
          summary: 'Start',
          body: 'Test',
        },
      },
    ])
    try {
      await exports.default.sendMessage(agentId, {
        requestId: 'task-race',
        content: 'Save progress',
      })
      await planned.promise
      expect(
        (await updateSettings(agentId, { toolPolicy: { task_write: 'deny' } })).apply.state,
      ).toBe('pending')
    } finally {
      resume.resolve()
    }
    await waitForAnswer(agentId, 'task-race')
    expect(bodies.at(-1)).toContain('denied by the agent')
    expect(await read(db, agentId, 'blocked')).toBeUndefined()
    expect(await memoryRevisions(db, [scope])).toEqual(revisions)
  })

  it('persists task progress via task_write, shows it in subsequent prompt sections, and reads via task_read', async () => {
    const agentId = await newAgentId()
    const firstTurn = scriptedTurn([
      {
        name: 'task_write',
        arguments: {
          slug: 'migrate-db',
          title: 'Migrate DB',
          status: 'in_progress',
          summary: 'Step 1 complete',
          body: 'Run step 2 after verifying checksums.',
        },
      },
    ])
    await say(agentId, 'task-step-1', 'Start DB migration')
    expect(firstTurn.at(-1)).toContain('migrate-db')
    expect(firstTurn.at(-1)).toContain('- [in_progress] migrate-db — Migrate DB: Step 1 complete')

    const secondTurn = scriptedTurn([{ name: 'task_read', arguments: { slug: 'migrate-db' } }])
    await say(agentId, 'task-step-2', 'Check migration progress')
    expect(secondTurn[0]).toContain('- [in_progress] migrate-db — Migrate DB: Step 1 complete')
    expect(secondTurn.at(-1)).toContain('Run step 2 after verifying checksums.')

    const tool = taskWriteCapability.taskWriteTool(
      {
        env,
        agentId: () => agentId,
        local: async () => {
          throw new Error('unused')
        },
        sharedSpaces: async () => [],
      },
      async () => {
        throw new Error('unused')
      },
    )
    expect(JSON.stringify(tool.parameters)).not.toContain('"archived"')
  })

  it('lists active and completed checkpoints when task_read has no slug', async () => {
    const agentId = await newAgentId()
    const empty = scriptedTurn([{ name: 'task_read', arguments: {} }])
    await say(agentId, 'task-list-empty', 'Any tasks?')
    expect(empty.at(-1)).toContain('No task checkpoints.')

    const checkpoint = (slug: string, status: string) => ({
      name: 'task_write',
      arguments: {
        slug,
        title: `Task ${slug}`,
        status,
        summary: `${slug} summary`,
        body: 'Notes.',
      },
    })
    const listed = scriptedTurn([
      checkpoint('open-task', 'in_progress'),
      checkpoint('done-task', 'completed'),
      { name: 'task_read', arguments: {} },
    ])
    await say(agentId, 'task-list', 'Record both tasks, then list them')
    const listing = listed.at(-1) ?? ''
    expect(listing).toContain(
      '- [in_progress] open-task (rev 1): Task open-task — open-task summary',
    )
    expect(listing).toContain('- [completed] done-task (rev 1): Task done-task — done-task summary')
  })
})
