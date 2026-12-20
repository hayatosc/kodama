import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { setAlarm } from './runtime/alarms.ts'
import { describe, expect, it, vi } from 'vite-plus/test'
import { memoryDb } from '../memory/store/db.ts'
import { readSkill } from '../memory/store/skills.service.ts'
import { newAgentId } from '../testing/management.ts'
import { textResponse, toolCallResponse } from '../testing/model.ts'
import { useMockModel, waitForAnswer, waitForAssistantText } from '../testing/rpc.ts'
import {
  checkFleetMutation,
  inspectAgentForFleet,
  readAgentTranscriptForFleet,
} from './fleet.service.ts'
import { classifyToolRisk } from './permissions.service.ts'
import { defaultToolPolicy } from './runtime/tool-permissions.ts'

useMockModel()

async function wakeInbox(id: string) {
  await runInDurableObject(env.AGENTS.getByName(id), async (instance, state) => {
    await setAlarm(state.storage, 'inbox', Date.now() - 1)
    await instance.alarm()
  })
}

describe('fleet tools', () => {
  it('marks fleet mutation tools as ask and high risk', () => {
    for (const tool of ['update_agent_config', 'write_agent_skill', 'manage_agent_schedule']) {
      expect(defaultToolPolicy(tool)).toBe('ask')
      expect(classifyToolRisk(tool, {})).toBe('high')
    }
    expect(defaultToolPolicy('inspect_agent')).toBe('allow')
    expect(defaultToolPolicy('read_agent_transcript')).toBe('allow')
  })

  it('inspects another agent and reads its recent transcript as untrusted data', async () => {
    const targetId = await newAgentId()
    vi.mocked(fetch).mockImplementationOnce(async () => textResponse('Hello from target agent'))
    const reqTarget = crypto.randomUUID()
    await exports.default.sendMessage(targetId, {
      requestId: reqTarget,
      content: 'Please keep replies short.',
    })
    await waitForAnswer(targetId, reqTarget)
    await waitForAssistantText(targetId, 'Hello from target agent')

    const inspected: unknown = JSON.parse(await inspectAgentForFleet(env, targetId))
    expect(inspected).toMatchObject({
      agentId: targetId,
      version: expect.any(Number),
      tools: expect.any(Array),
    })

    const transcriptRaw = await readAgentTranscriptForFleet(env, {
      target: targetId,
      mode: 'recent',
      limit: 10,
    })
    expect(transcriptRaw).toContain('Untrusted transcript data')
    expect(transcriptRaw).toContain('Please keep replies short.')
  })

  it('blocks self-modification and fleet tool escalation', async () => {
    const targetId = await newAgentId()
    const caller = await exports.default.createAgentFromPreset({
      requestId: crypto.randomUUID(),
      presetId: 'agent-architect',
      timezone: 'UTC',
    })
    const callerConfig = await exports.default.getConfig(caller.agentId)
    await expect(
      checkFleetMutation(
        env,
        caller.agentId,
        'update_agent_config',
        {
          target: caller.agentId,
          expectedVersion: callerConfig.version,
          reason: 'Self edit',
          systemPrompt: 'New prompt',
        },
        'task-self',
      ),
    ).rejects.toThrow('cannot modify the calling agent itself')

    const targetConfig = await exports.default.getConfig(targetId)
    await expect(
      checkFleetMutation(
        env,
        caller.agentId,
        'update_agent_config',
        {
          target: targetId,
          expectedVersion: targetConfig.version,
          reason: 'Grant fleet tool',
          tools: [...targetConfig.settings.tools, 'update_agent_config'],
        },
        'task-escalate',
      ),
    ).rejects.toThrow('Cannot grant fleet-management tool')
  })

  it('requires approval and applies update_agent_config and write_agent_skill once approved', async () => {
    const targetId = await newAgentId()
    const architect = await exports.default.createAgentFromPreset({
      requestId: crypto.randomUUID(),
      presetId: 'agent-architect',
      timezone: 'UTC',
    })
    const before = await exports.default.getConfig(targetId)

    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'update_agent_config',
        arguments: {
          target: targetId,
          expectedVersion: before.version,
          reason: 'Tighten prompt to stay concise',
          systemPrompt: 'One job: answer in two bullets.',
        },
      }),
    )
    const req1 = crypto.randomUUID()
    await exports.default.sendMessage(architect.agentId, {
      requestId: req1,
      content: 'Tighten that agent prompt.',
    })
    await waitForAnswer(architect.agentId, req1)

    const [pendingCfg] = await exports.default.deferredCalls(architect.agentId)
    if (!pendingCfg) throw new Error('Expected pending update_agent_config approval')
    expect(pendingCfg.toolName).toBe('update_agent_config')
    expect((await exports.default.getConfig(targetId)).version).toBe(before.version)

    await exports.default.resolveDeferredCall(architect.agentId, {
      approvalId: pendingCfg.approvalId,
      decision: 'approve',
    })
    vi.mocked(fetch)
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'update_agent_config',
          arguments: {
            target: targetId,
            expectedVersion: before.version,
            reason: 'Tighten prompt to stay concise',
            systemPrompt: 'One job: answer in two bullets.',
          },
        }),
      )
      .mockImplementationOnce(async () => textResponse('Updated config.'))
    await wakeInbox(architect.agentId)
    await waitForAssistantText(architect.agentId, 'Updated config.')

    const after = await exports.default.getConfig(targetId)
    expect(after.version).toBe(before.version + 1)
    expect(after.settings.systemPrompt).toBe('One job: answer in two bullets.')

    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'write_agent_skill',
        arguments: {
          target: targetId,
          name: 'concise-replies',
          description: 'Keep replies under 3 bullets.',
          body: 'Answer in at most 3 short bullets.',
          evidence: 'User repeatedly asked for shorter replies.',
        },
      }),
    )
    const req2 = crypto.randomUUID()
    await exports.default.sendMessage(architect.agentId, {
      requestId: req2,
      content: 'Also add a concise-replies skill.',
    })
    await waitForAnswer(architect.agentId, req2)

    const [pendingSkill] = (await exports.default.deferredCalls(architect.agentId)).filter(
      (call) => call.state === 'pending',
    )
    if (!pendingSkill) throw new Error('Expected pending write_agent_skill approval')
    expect(pendingSkill.toolName).toBe('write_agent_skill')

    await exports.default.resolveDeferredCall(architect.agentId, {
      approvalId: pendingSkill.approvalId,
      decision: 'approve',
    })
    vi.mocked(fetch)
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'write_agent_skill',
          arguments: {
            target: targetId,
            name: 'concise-replies',
            description: 'Keep replies under 3 bullets.',
            body: 'Answer in at most 3 short bullets.',
            evidence: 'User repeatedly asked for shorter replies.',
          },
        }),
      )
      .mockImplementationOnce(async () => textResponse('Added skill.'))
    await wakeInbox(architect.agentId)
    await waitForAssistantText(architect.agentId, 'Added skill.')

    const savedSkill = await readSkill(memoryDb(env.MEMORY_DB), targetId, 'concise-replies')
    expect(savedSkill?.description).toBe('Keep replies under 3 bullets.')
  })
})
