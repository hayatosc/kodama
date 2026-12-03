/**
 * `create_agent` through a real agent: approval by default, the creator's model and credential,
 * and the audit row naming the creator.
 *
 * @module
 */
import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vite-plus/test'
import { managementDb } from '../control-plane/db.ts'
import { deleteCredentialGrantStatement } from '../credentials/grants.repository.ts'
import { revokeCredentialStatement } from '../credentials/vault.repository.ts'
import { newAgentId, updateSettings } from '../testing/management.ts'
import { requestBody, textResponse, toolCallResponse } from '../testing/model.ts'
import { useMockModel, waitForAnswer } from '../testing/rpc.ts'
import { checkAgentFromChat, createAgentFromChat } from './create-agent.service.ts'
import { classifyToolRisk, defaultToolPolicy } from './permissions.service.ts'
import { setAlarm } from './runtime/alarms.ts'
import '@earendil-works/pi-ai/api/openai-responses'

useMockModel()

async function wakeInbox(id: string) {
  await runInDurableObject(env.AGENTS.getByName(id), async (instance, state) => {
    await setAlarm(state.storage, 'inbox', Date.now() - 1)
    await instance.alarm()
  })
}

describe('create_agent', () => {
  it('asks for approval unless the policy says otherwise', () => {
    expect(defaultToolPolicy('create_agent')).toBe('ask')
    expect(defaultToolPolicy('web_search')).toBe('allow')
    expect(classifyToolRisk('create_agent', {})).toBe('high')
  })

  it('creates the approved agent with the creator’s model and credential', async () => {
    const id = await newAgentId()
    const creator = await exports.default.getConfig(id)
    const slug = `made-${id.slice(-12)}`
    const args = {
      displayName: 'Researcher',
      slug,
      systemPrompt: 'You research papers.',
      extraTools: ['current_time'],
    }

    let deferredOutput = ''
    vi.mocked(fetch)
      .mockImplementationOnce(async () =>
        toolCallResponse({ name: 'create_agent', arguments: args }),
      )
      .mockImplementationOnce(async (_input, init) => {
        deferredOutput = requestBody(init)
        return textResponse('Waiting for your approval.')
      })
    await exports.default.sendMessage(id, {
      requestId: 'req-create-agent',
      content: 'Make a research agent.',
    })
    await waitForAnswer(id, 'req-create-agent')

    expect(deferredOutput).toContain('\\"status\\":\\"deferred\\"')
    expect((await exports.default.listAgents()).some((agent) => agent.slug === slug)).toBe(false)
    const [pending] = await exports.default.deferredCalls(id)
    if (!pending) throw new Error('Expected a pending approval')
    expect(pending.toolName).toBe('create_agent')
    const { provider, modelId } = creator.settings.model
    expect(pending.reason).toContain(`model ${provider}/${modelId}`)
    expect(pending.reason).toContain(`this agent's ${provider} credential`)

    await exports.default.resolveDeferredCall(id, {
      approvalId: pending.approvalId,
      decision: 'approve',
    })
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
    await waitForAnswer(id, `approval-${pending.approvalId}-approve`)

    const agent = (await exports.default.listAgents()).find((row) => row.slug === slug)
    if (!agent) throw new Error('Expected the new agent')
    expect(created).toContain(agent.agentId)
    expect(agent).toMatchObject({ displayName: 'Researcher', status: 'active' })
    const { settings } = await exports.default.getConfig(agent.agentId)
    expect(settings.systemPrompt).toBe('You research papers.')
    expect(settings.model).toEqual(creator.settings.model)
    expect(settings.tools).toEqual([
      'web_search',
      'web_fetch',
      'mcp_registration',
      'send_outbox',
      'create_agent',
      'current_time',
    ])
    expect(settings.credentials).toEqual({
      primary: { [provider]: creator.settings.credentials?.primary[provider] },
    })
    using audit = await exports.default.audit({ targetId: agent.agentId })
    expect(audit.entries).toContainEqual(
      expect.objectContaining({
        action: 'agent.create',
        source: 'system',
        detail: { displayName: 'Researcher', slug, createdBy: id },
      }),
    )
  })

  it('asks again instead of creating when the creator’s model changed after approval', async () => {
    const id = await newAgentId()
    const slug = `moved-${id.slice(-12)}`
    const args = { displayName: 'Moved', slug }
    const turn = (requestId: string) => {
      vi.mocked(fetch)
        .mockImplementationOnce(async () =>
          toolCallResponse({ name: 'create_agent', arguments: args }),
        )
        .mockImplementationOnce(async () => textResponse('Done.'))
      return requestId
    }
    await exports.default.sendMessage(id, {
      requestId: turn('req-create-moved'),
      content: 'Make one.',
    })
    await waitForAnswer(id, 'req-create-moved')
    const [approved] = await exports.default.deferredCalls(id)
    if (!approved) throw new Error('Expected a pending approval')
    await exports.default.resolveDeferredCall(id, {
      approvalId: approved.approvalId,
      decision: 'approve',
    })

    await updateSettings(id, { model: { provider: 'openai', modelId: 'gpt-6-sol' } })
    turn('retry')
    await wakeInbox(id)
    await waitForAnswer(id, `approval-${approved.approvalId}-approve`)

    expect((await exports.default.listAgents()).some((agent) => agent.slug === slug)).toBe(false)
    const calls = await exports.default.deferredCalls(id)
    expect(calls.find((call) => call.approvalId === approved.approvalId)?.state).toBe('approved')
    const pending = calls.filter((call) => call.state === 'pending')
    expect(pending).toEqual([expect.objectContaining({ toolName: 'create_agent' })])
    expect(pending[0]?.reason).toContain('model openai/gpt-6-sol')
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

  it('refuses a model whose provider the creator has no credential for', async () => {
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
          arguments: { displayName: 'Bad slug', slug: 'Not A Slug' },
        }),
      )
      .mockImplementationOnce(async (_input, init) => {
        result = requestBody(init)
        return textResponse('That slug is invalid.')
      })
    await exports.default.sendMessage(id, { requestId: 'req-bad-slug', content: 'Make one.' })
    await waitForAnswer(id, 'req-bad-slug')

    expect(result).not.toContain('\\"status\\":\\"deferred\\"')
    expect(result).toContain('slug')
    expect(await exports.default.deferredCalls(id)).toEqual([])
  })
  it('creates nothing when the creator lost its credential before the creation committed', async () => {
    const id = await newAgentId()
    const { settings } = await exports.default.getConfig(id)
    const credentialId = settings.credentials?.primary[settings.model.provider]
    if (credentialId === undefined) throw new Error('Missing creator credential')
    const real = env.MANAGEMENT_DB
    let first = true
    const racing = new Proxy(real, {
      get(target, key) {
        if (key === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            if (first) {
              first = false
              await deleteCredentialGrantStatement(managementDb(real), credentialId, id).run()
            }
            return target.batch(statements)
          }
        const value: unknown = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    await expect(
      createAgentFromChat(
        { ...env, CLI_TOKEN: '', MANAGEMENT_DB: racing },
        id,
        settings,
        { displayName: 'Ungranted' },
        'task-ungranted',
      ),
    ).rejects.toThrow('credential_unavailable')
    expect(
      (await exports.default.listAgents()).some((agent) => agent.displayName === 'Ungranted'),
    ).toBe(false)
  })
  it('creates nothing when the creator’s credential was revoked before the creation committed', async () => {
    const id = await newAgentId()
    // The creator's own key, so revoking it leaves the key other tests share alone.
    const { credentialId } = await exports.default.putCredential({
      requestId: `revoked-${id}`,
      provider: 'openai',
      secret: `sk-revoked-creator-${id}`,
    })
    await exports.default.grantCredential(credentialId, id)
    await exports.default.assignCredential(credentialId, id)
    const { settings } = await exports.default.getConfig(id)
    const real = env.MANAGEMENT_DB
    let first = true
    const racing = new Proxy(real, {
      get(target, key) {
        if (key === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            if (first) {
              first = false
              await revokeCredentialStatement(managementDb(real), credentialId, Date.now()).run()
            }
            return target.batch(statements)
          }
        const value: unknown = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    await expect(
      createAgentFromChat(
        { ...env, CLI_TOKEN: '', MANAGEMENT_DB: racing },
        id,
        settings,
        { displayName: 'Revoked' },
        'task-revoked',
      ),
    ).rejects.toThrow('credential_unavailable')
    expect(
      (await exports.default.listAgents()).some((agent) => agent.displayName === 'Revoked'),
    ).toBe(false)
  })
  it('returns the agent a task already created even after the creator lost the credential it passed on', async () => {
    const id = await newAgentId()
    const { settings } = await exports.default.getConfig(id)
    const credentialId = settings.credentials?.primary[settings.model.provider]
    if (credentialId === undefined) throw new Error('Missing creator credential')
    const chatEnv = { ...env, CLI_TOKEN: '' as const }
    const input = { displayName: 'Orphaned replay' }
    const created: unknown = JSON.parse(
      await createAgentFromChat(chatEnv, id, settings, input, 'task-unassigned'),
    )
    await exports.default.unassignCredential(credentialId, id)
    const { settings: after } = await exports.default.getConfig(id)
    expect(after.credentials?.primary[after.model.provider]).toBeUndefined()

    expect(await checkAgentFromChat(chatEnv, id, after, input, 'task-unassigned')).toMatchObject({
      committed: true,
    })
    const replayed: unknown = JSON.parse(
      await createAgentFromChat(chatEnv, id, after, input, 'task-unassigned'),
    )
    expect(replayed).toEqual(created)
    await expect(
      checkAgentFromChat(chatEnv, id, after, input, 'task-unassigned-other'),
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
