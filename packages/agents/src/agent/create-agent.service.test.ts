import { runInDurableObject } from 'cloudflare:test'
import { createAgentModels } from '../control-plane/models.ts'
import { env, exports } from 'cloudflare:workers'
import * as v from 'valibot'
import { describe, expect, it, vi } from 'vite-plus/test'
import { newAgentId, updateSettings } from '../testing/management.ts'
import { holdAlarms, wakeInbox } from '../testing/inbox.ts'
import { requestBody, textResponse, toolCallResponse, toolOutputs } from '../testing/model.ts'
import {
  rejectionInObject,
  useMockModel,
  waitForAssistantText,
  waitForAnswer,
} from '../testing/rpc.ts'
import type { AvatarChoice } from '../protocol.ts'
import { checkAgentFromChat, createAgentFromChat } from './create-agent.service.ts'
import * as audit from '../control-plane/audit.service.ts'
import { classifyToolRisk } from './permissions.service.ts'
import { defaultToolPolicy } from './runtime/tool-permissions.ts'

useMockModel()
holdAlarms()

describe('create_agent', () => {
  it.each<{ proposal?: AvatarChoice; override?: AvatarChoice; expected?: AvatarChoice }>([
    {},
    { proposal: { accessory: 'mortarboard' }, expected: { accessory: 'mortarboard' } },
    {
      proposal: { color: 'red', accessory: 'mortarboard' },
      override: { color: 'sky', plumage: 'chick', accessory: 'beret' },
      expected: { color: 'sky', plumage: 'chick', accessory: 'beret' },
    },
  ])(
    'dresses the approved agent in $expected ($proposal → $override)',
    async ({ proposal, override, expected }) => {
      const id = await newAgentId()
      const displayName = `dressed-${id.slice(-12)}`
      const args = { displayName, ...(proposal && { avatar: proposal }) }
      vi.mocked(fetch).mockImplementationOnce(async () =>
        toolCallResponse({ name: 'create_agent', arguments: args }),
      )
      await exports.default.sendMessage(id, { requestId: 'req-dress', content: 'Make one.' })
      await waitForAnswer(id, 'req-dress')
      const [pending] = await exports.default.deferredCalls(id)
      if (!pending) throw new Error('Expected a pending approval')

      await exports.default.resolveDeferredCall(id, {
        approvalId: pending.approvalId,
        decision: 'approve',
        ...(override && { agentAvatar: override }),
      })
      if (override)
        expect(
          await rejectionInObject(env.AGENTS.getByName(id), (agent) =>
            agent.resolveDeferredCall({
              approvalId: pending.approvalId,
              decision: 'approve',
              agentAvatar: { accessory: 'leaf' },
            }),
          ),
        ).toContain('approval_avatar_conflict')
      vi.mocked(fetch)
        .mockImplementationOnce(async () =>
          toolCallResponse({ name: 'create_agent', arguments: args }),
        )
        .mockImplementationOnce(async () => textResponse('Dressed it.'))
      await wakeInbox(id)
      await waitForAssistantText(id, 'Dressed it.')

      const agent = (await exports.default.listAgents()).find(
        (row) => row.displayName === displayName,
      )
      expect(agent?.status).toBe('active')
      expect(agent?.avatar).toEqual(expected)
    },
  )

  it('reserves the work of a new agent with one approval, in the time zone of the user', async () => {
    const id = await newAgentId()
    const displayName = `teacher-${id.slice(-12)}`
    const call = {
      name: 'create_agent',
      arguments: {
        displayName,
        reservations: [
          {
            schedule: { kind: 'cron', expression: '0 7 * * *', timezone: 'Asia/Tokyo' },
            instruction: 'Ask one question',
          },
        ],
      },
    }
    vi.mocked(fetch).mockImplementationOnce(async () => toolCallResponse(call))
    await exports.default.sendMessage(id, {
      requestId: 'teach',
      content: 'Make a teacher that asks me something at 7 every morning.',
      timezone: 'Asia/Tokyo',
    })
    await waitForAnswer(id, 'teach')
    const [pending] = await exports.default.deferredCalls(id)
    if (!pending) throw new Error('Expected a pending approval')
    expect(pending.reason).toContain('予約を1件追加します')
    let outputs: string[] = []
    vi.mocked(fetch)
      .mockImplementationOnce(async () => toolCallResponse(call))
      .mockImplementationOnce(async (_input, init) => {
        outputs = toolOutputs(requestBody(init))
        return textResponse('Reserved.')
      })
    await exports.default.resolveDeferredCall(id, {
      approvalId: pending.approvalId,
      decision: 'approve',
    })
    await wakeInbox(id)
    await waitForAssistantText(id, 'Reserved.')
    expect(outputs.at(-1)).toContain('07:00:00 +0900')
    const agent = (await exports.default.listAgents()).find(
      (row) => row.displayName === displayName,
    )
    if (!agent) throw new Error('Expected the new agent')
    const { tasks } = await exports.default.scheduledTasks(agent.agentId)
    expect(tasks).toMatchObject([{ instruction: 'Ask one question' }])
    expect((await exports.default.pendingApprovals(id)).calls).toHaveLength(0)
  })

  it('creates and reserves once when an approved creation is replayed', async () => {
    const id = await newAgentId()
    const { settings } = await exports.default.getConfig(id)
    const input = {
      displayName: `replayed-${id.slice(-12)}`,
      reservations: [
        { schedule: { kind: 'interval' as const, every_seconds: 3600 }, instruction: 'Check' },
      ],
    }
    await expect(
      createAgentFromChat({ ...env, CLI_TOKEN: '' }, id, settings, input, 'task'),
    ).rejects.toThrow('approval_required')
    const { binding } = await checkAgentFromChat(
      { ...env, CLI_TOKEN: '' },
      id,
      settings,
      input,
      'task',
    )
    const first: unknown = JSON.parse(
      await createAgentFromChat({ ...env, CLI_TOKEN: '' }, id, settings, input, 'task', binding),
    )
    const second: unknown = JSON.parse(
      await createAgentFromChat({ ...env, CLI_TOKEN: '' }, id, settings, input, 'task', binding),
    )
    expect(second).toEqual(first)
    const { agentId } = v.parse(v.object({ agentId: v.string() }), first)
    expect((await exports.default.scheduledTasks(agentId)).tasks).toHaveLength(1)
  })

  it('refuses a reservation that can never run before asking for approval', async () => {
    const id = await newAgentId()
    const { settings } = await exports.default.getConfig(id)
    const input = {
      displayName: 'never',
      reservations: [
        {
          schedule: { kind: 'cron', expression: '0 9 30 2 *', timezone: 'UTC' },
          instruction: 'Never',
        },
      ],
    }
    await expect(
      checkAgentFromChat({ ...env, CLI_TOKEN: '' }, id, settings, input, 'task'),
    ).rejects.toThrow('schedule_empty')
  })

  it.each([
    { content: '献立を考えてくれるエージェントを作って', made: true },
    { content: '献立の相談に乗ってほしい', made: false },
    { content: 'example.com を読んで、合うエージェントを作って', made: false, reads: true },
    { content: '献立のエージェントを作って', made: false, tools: ['create_agent'] },
    { content: '毎朝7時に献立を出すエージェントを作って', made: true, reserves: true },
    { content: '献立を出すエージェントを作って', made: false, reserves: true },
    {
      content: '毎朝7時に献立を出すエージェントを作って',
      made: false,
      reserves: true,
      asks: 'schedule_task',
    },
  ])('makes an agent at once only when asked for it: $content', async (request) => {
    const id = await newAgentId()
    if (request.tools) await updateSettings(id, { tools: request.tools })
    if (request.asks) await updateSettings(id, { toolPolicy: { [request.asks]: 'ask' } })
    const displayName = `direct-${id.slice(-12)}`
    const reservations = [
      { schedule: { kind: 'interval', every_seconds: 86_400 }, instruction: 'Suggest a menu' },
    ]
    if (request.reads)
      vi.mocked(fetch).mockImplementationOnce(async () =>
        toolCallResponse({ name: 'execute_code', arguments: { code: 'export default () => 1' } }),
      )
    vi.mocked(fetch)
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'create_agent',
          arguments: { displayName, ...(request.reserves && { reservations }) },
        }),
      )
      .mockImplementationOnce(async () => textResponse('Done.'))
    await exports.default.sendMessage(id, { requestId: 'direct', content: request.content })
    await waitForAnswer(id, 'direct')
    const agents = await exports.default.listAgents()
    expect(agents.some((agent) => agent.displayName === displayName)).toBe(request.made)
    expect(await exports.default.deferredCalls(id)).toHaveLength(request.made ? 0 : 1)
  })

  it('asks for approval unless the policy says otherwise', () => {
    expect(defaultToolPolicy('create_agent')).toBe('auto')
    expect(defaultToolPolicy('web_search')).toBe('allow')
    expect(classifyToolRisk('create_agent', {})).toBe('high')
  })

  it.each([
    { proposal: undefined, override: undefined, expected: 'standard' },
    { proposal: 'ask', override: undefined, expected: 'ask' },
    { proposal: 'standard', override: 'web', expected: 'web' },
    { proposal: 'web', override: 'ask', expected: 'ask' },
  ] as const)(
    'creates the approved agent with permissions $expected ($proposal → $override)',
    async ({ proposal, override, expected }) => {
      const id = await newAgentId()
      const creator = await exports.default.getConfig(id)
      const displayName = `Researcher-${id.slice(-12)}`
      const args = {
        displayName,
        systemPrompt: 'You research papers.',
        ...(proposal && { permissions: proposal }),
      }

      vi.mocked(fetch).mockImplementationOnce(async () =>
        toolCallResponse({ name: 'create_agent', arguments: args }),
      )

      await exports.default.sendMessage(id, {
        requestId: 'req-create-agent',
        content: 'I need help with research.',
      })
      await waitForAnswer(id, 'req-create-agent')

      using report = await exports.default.diagnostics(id)
      expect(report.events.filter((step) => step.message === 'chat.model.started')).toHaveLength(1)
      expect(
        (await exports.default.listAgents()).some((agent) => agent.displayName === displayName),
      ).toBe(false)
      const [pending] = await exports.default.deferredCalls(id)
      if (!pending) throw new Error('Expected a pending approval')
      expect(pending.toolName).toBe('create_agent')
      const { provider, modelId } = creator.settings.model
      const modelName = createAgentModels().getModel(provider, modelId)?.name
      expect(pending.reason).toContain(`「${displayName}」を作成します。`)
      expect(pending.reason).toContain(`モデルは ${modelName}、`)

      await exports.default.resolveDeferredCall(id, {
        approvalId: pending.approvalId,
        decision: 'approve',
        ...(override && { agentPermissions: override }),
      })
      if (override)
        expect(
          await rejectionInObject(env.AGENTS.getByName(id), (agent) =>
            agent.resolveDeferredCall({
              approvalId: pending.approvalId,
              decision: 'approve',
              agentPermissions: 'standard',
            }),
          ),
        ).toContain('approval_permissions_conflict')
      let created = ''
      vi.mocked(fetch)
        .mockImplementationOnce(async () =>
          toolCallResponse({ name: 'create_agent', arguments: args }),
        )
        .mockImplementationOnce(async (_input, init) => {
          created = requestBody(init)
          return textResponse('Created Researcher.')
        })
      await wakeInbox(id)
      await waitForAssistantText(id, 'Created Researcher.')

      const agent = (await exports.default.listAgents()).find(
        (row) => row.displayName === displayName,
      )
      if (!agent) throw new Error('Expected the new agent')
      expect(created).toContain(agent.agentId)
      expect(agent).toMatchObject({ displayName, status: 'active' })
      const { settings } = await exports.default.getConfig(agent.agentId)
      expect(settings.systemPrompt).toBe('You research papers.')
      expect(settings.model).toEqual(creator.settings.model)
      if (expected === 'web') {
        expect(settings.tools).toEqual(['current_time', 'send_outbox', 'web_search', 'web_fetch'])
      } else {
        expect(settings.tools).toEqual(creator.settings.tools)
        expect(settings.tools.filter((name) => name === 'current_time')).toHaveLength(1)
        const effective = (name: string) => settings.toolPolicy?.[name] ?? defaultToolPolicy(name)
        for (const name of ['execute_code', 'web_search', 'create_artifact', 'read_artifact'])
          expect(effective(name)).toBe(expected === 'ask' ? 'ask' : 'allow')
        for (const name of [
          'create_agent',
          'contact_agent',
          'delete_artifact',
          'schedule_task',
          'update_scheduled_task',
          'cancel_scheduled_task',
        ])
          expect(effective(name)).toBe(expected === 'ask' ? 'ask' : 'auto')
      }
      using audit = await exports.default.audit({ targetId: agent.agentId })
      expect(audit.entries).toContainEqual(
        expect.objectContaining({
          action: 'agent.create',
          source: 'system',
          detail: { displayName, createdBy: id },
        }),
      )
    },
  )

  it.each(['ask', 'deny'] as const)(
    'honors a pending %s received during the final creation audit lookup',
    async (policy) => {
      const id = await newAgentId()
      await updateSettings(id, {
        toolPolicy: {
          create_agent: 'allow',
          update_agent_config: 'auto',
          delete_artifact: 'auto',
          manage_agent_schedule: 'auto',
        },
      })
      const displayName = `Blocked-${id.slice(-12)}`
      const read = audit.auditByOpId
      const lookup = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      let reads = 0
      const spy = vi.spyOn(audit, 'auditByOpId').mockImplementation(async (db, opId) => {
        const row = await read(db, opId)
        if (opId.startsWith('agent.create:chat-') && ++reads === 2) {
          lookup.resolve()
          await resume.promise
        }
        return row
      })
      let output = ''
      vi.mocked(fetch)
        .mockImplementationOnce(async () =>
          toolCallResponse({ name: 'create_agent', arguments: { displayName } }),
        )
        .mockImplementationOnce(async (_, init) => {
          output = requestBody(init)
          return textResponse('Finished')
        })
      try {
        await exports.default.sendMessage(id, {
          requestId: 'create-race',
          content: 'Create an agent',
        })
        await lookup.promise
        expect(
          (await updateSettings(id, { toolPolicy: { create_agent: policy } })).apply.state,
        ).toBe('pending')
      } finally {
        spy.mockRestore()
        resume.resolve()
      }
      await waitForAnswer(id, 'create-race')
      expect(output).toContain(policy === 'ask' ? 'approval_required' : 'denied by the agent')
      expect(
        (await exports.default.listAgents()).some((row) => row.displayName === displayName),
      ).toBe(false)
    },
  )

  it('requires a one-shot decision before an allowed creator can expand its tools', async () => {
    const id = await newAgentId()
    await updateSettings(id, { tools: ['create_agent'], toolPolicy: { create_agent: 'allow' } })
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({ name: 'create_agent', arguments: { displayName: 'More tools' } }),
    )
    await exports.default.sendMessage(id, {
      requestId: 'expand',
      content: 'Create a standard agent',
    })
    await waitForAnswer(id, 'expand')
    const [request] = await exports.default.deferredCalls(id)
    expect(request?.reason).toMatch(
      /^「More tools」を作成します。.*作成元のエージェントにはない機能も使えます。$/u,
    )
    expect(request?.grantTarget).toBeUndefined()
  })

  it('asks again instead of creating when the creator’s model changed after approval', async () => {
    const id = await newAgentId()
    const displayName = `Moved-${id.slice(-12)}`
    const args = { displayName }
    const turn = (requestId: string) => {
      vi.mocked(fetch).mockImplementationOnce(async () =>
        toolCallResponse({ name: 'create_agent', arguments: args }),
      )

      return requestId
    }
    await exports.default.sendMessage(id, {
      requestId: turn('req-create-moved'),
      content: 'Make one.',
    })
    await waitForAnswer(id, 'req-create-moved')
    const [approved] = await exports.default.deferredCalls(id)
    if (!approved) throw new Error('Expected a pending approval')
    await runInDurableObject(env.AGENTS.getByName(id), async (instance, state) => {
      await instance.resolveDeferredCall({
        approvalId: approved.approvalId,
        decision: 'approve',
      })
      await state.storage.deleteAlarm()
    })

    await updateSettings(id, { model: { provider: 'openai', modelId: 'gpt-6-sol' } })
    turn('retry')
    await wakeInbox(id)
    await expect.poll(async () => (await exports.default.deferredCalls(id)).length).toBe(2)

    expect(
      (await exports.default.listAgents()).some((agent) => agent.displayName === displayName),
    ).toBe(false)
    const calls = await exports.default.deferredCalls(id)
    expect(calls.find((call) => call.approvalId === approved.approvalId)?.state).toBe('approved')
    const pending = calls.filter((call) => call.state === 'pending')
    expect(pending).toEqual([expect.objectContaining({ toolName: 'create_agent' })])
    expect(pending[0]?.reason).toContain('モデルは GPT-6 Sol')
  })

  it('rechecks the creator’s current permissions before unapproved provisioning', async () => {
    const id = await newAgentId()
    const { settings } = await exports.default.getConfig(id)
    await updateSettings(id, { tools: ['create_agent'], toolPolicy: { create_agent: 'allow' } })
    await expect(
      createAgentFromChat(
        { ...env, CLI_TOKEN: '' },
        id,
        settings,
        { displayName: 'Stale' },
        'stale-creator',
      ),
    ).rejects.toThrow('approval_required')
  })

  it('refuses to create from settings other than the approved ones', async () => {
    const id = await newAgentId()
    const { settings } = await exports.default.getConfig(id)
    await expect(
      createAgentFromChat(
        { ...env, CLI_TOKEN: '' },
        id,
        settings,
        { displayName: 'Stale' },
        'task-stale',
        'other',
      ),
    ).rejects.toThrow('create_agent_changed')
    expect(
      (await exports.default.listAgents()).some((agent) => agent.displayName === 'Stale'),
    ).toBe(false)
  })

  it('refuses a model whose provider has no credential', async () => {
    const id = await newAgentId()
    await updateSettings(id, { toolPolicy: { create_agent: 'allow' } })
    let result = ''
    vi.mocked(fetch)
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'create_agent',
          arguments: {
            displayName: 'Elsewhere',
            model: { provider: 'anthropic', modelId: 'claude-opus-4-5' },
          },
        }),
      )
      .mockImplementationOnce(async (_input, init) => {
        result = requestBody(init)
        return textResponse('No credential.')
      })
    await exports.default.sendMessage(id, { requestId: 'req-no-credential', content: 'Make one.' })
    await waitForAnswer(id, 'req-no-credential')

    expect(result).toContain('credential_required')
    expect(
      (await exports.default.listAgents()).some((agent) => agent.displayName === 'Elsewhere'),
    ).toBe(false)
  })

  it('refuses a request that cannot succeed before asking for approval', async () => {
    const id = await newAgentId()
    let result = ''
    vi.mocked(fetch)
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'create_agent',
          arguments: { displayName: '   ' },
        }),
      )
      .mockImplementationOnce(async (_input, init) => {
        result = requestBody(init)
        return textResponse('The display name is missing.')
      })
    await exports.default.sendMessage(id, { requestId: 'req-bad-name', content: 'Make one.' })
    await waitForAnswer(id, 'req-bad-name')

    expect(result).not.toContain('\\"status\\":\\"deferred\\"')
    expect(result).toContain('displayName')
    expect(await exports.default.deferredCalls(id)).toEqual([])
  })
  it('returns the agent a task already created even after its provider lost the credential', async () => {
    const id = await newAgentId()
    const { settings } = await exports.default.getConfig(id)
    const { credentialId } = await exports.default.putCredential({
      requestId: `create-google-${id}`,
      provider: 'google',
      secret: `google-key-${id}`,
    })
    const chatEnv = { ...env, CLI_TOKEN: '' as const }
    const input = {
      displayName: 'Orphaned replay',
      model: { provider: 'google', modelId: 'gemini-2.5-flash' },
    }
    const plan = await checkAgentFromChat(chatEnv, id, settings, input, 'task-revoked')
    expect(plan.elevation).toBe(true)
    const created: unknown = JSON.parse(
      await createAgentFromChat(chatEnv, id, settings, input, 'task-revoked', plan.binding),
    )
    await exports.default.revokeCredential(credentialId)

    expect(await checkAgentFromChat(chatEnv, id, settings, input, 'task-revoked')).toMatchObject({
      committed: true,
    })
    const replayed: unknown = JSON.parse(
      await createAgentFromChat(chatEnv, id, settings, input, 'task-revoked'),
    )
    expect(replayed).toEqual(created)
    await expect(
      checkAgentFromChat(chatEnv, id, settings, input, 'task-revoked-other'),
    ).rejects.toThrow('credential_required')
  })
  it('returns the agent a task already created when that task runs again, and only to it', async () => {
    const id = await newAgentId()
    const { settings } = await exports.default.getConfig(id)
    const chatEnv = { ...env, CLI_TOKEN: '' as const }
    const input = { displayName: 'Replayed' }
    const first = await checkAgentFromChat(chatEnv, id, settings, input, 'task-replay')
    expect(first.committed).toBe(false)
    const created: unknown = JSON.parse(
      await createAgentFromChat(chatEnv, id, settings, input, 'task-replay', first.binding),
    )

    expect(await checkAgentFromChat(chatEnv, id, settings, input, 'task-replay')).toMatchObject({
      committed: true,
    })
    expect(await checkAgentFromChat(chatEnv, id, settings, input, 'task-other')).toMatchObject({
      committed: false,
    })
    const replayed: unknown = JSON.parse(
      await createAgentFromChat(chatEnv, id, settings, input, 'task-replay'),
    )
    expect(replayed).toEqual(created)
    expect(
      (await exports.default.listAgents()).filter((agent) => agent.displayName === 'Replayed'),
    ).toHaveLength(1)
  })
})
