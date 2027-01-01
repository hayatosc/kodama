import { uuidv7 } from '../../../../shared/uuid.ts'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { context, db, runScriptedJob } from '../../../../testing/memory.ts'
import { readSkill, writeSkill } from '../../../memory/store/skills.ts'
import { seedOnce } from '../../../../testing/management.ts'

beforeAll(seedOnce)

afterEach(() => vi.restoreAllMocks())

const deploy = {
  name: 'deploy',
  description: 'How to deploy',
  body: 'Run the checks, then deploy.',
  evidence: 'entries 4-9',
}

describe('skill tools', () => {
  it('pages large skill catalogs and continues reading the procedure without losing evidence', async () => {
    const agentId = uuidv7()
    const description = '説'.repeat(1024)
    const body = '実行\n'.repeat(2400) + '完了'
    for (let i = 0; i < 18; i++)
      await writeSkill(db, context(), {
        agentId,
        name: `guide-${String(i).padStart(2, '0')}`,
        description,
        body,
        evidence: 'confirmed',
      })
    const content = 'revision=1\nevidence: confirmed\n\n' + body
    const { outputs } = await runScriptedJob(
      { kind: 'consolidate', scope: `agent:${agentId}`, day: '2026-10-01' },
      [
        { name: 'list_skills', arguments: {} },
        { name: 'list_skills', arguments: { cursor: 'guide-15' } },
        { name: 'read_skill', arguments: { name: 'guide-16' } },
        { name: 'read_skill', arguments: { name: 'guide-16', offset: content.length - 2 } },
      ],
    )
    expect(outputs[0]).toMatch(/\[Continue with cursor=guide-15\]$/u)
    expect(outputs[1]).toBe(
      ['guide-16', 'guide-17']
        .map((name) => `- ${name} status=active revision=1: ${description}`)
        .join('\n'),
    )
    expect(outputs[2]).toContain('revision=1\nevidence: confirmed')
    expect(outputs[2]).toMatch(/\[Continue with offset=\d+\]$/u)
    expect(outputs[3]).toBe('完了')
  })

  it('keeps skill writes scoped to the job agent even with extra model arguments', async () => {
    const agentId = uuidv7()
    const other = uuidv7()
    await runScriptedJob({ kind: 'consolidate', scope: `agent:${agentId}`, day: '2026-10-01' }, [
      { name: 'skill_write', arguments: { ...deploy, agentId: other } },
    ])
    expect(await readSkill(db, other, deploy.name)).toBeUndefined()
    expect(await readSkill(db, agentId, deploy.name)).toMatchObject(deploy)
  })

  it('lists, writes, reads, archives, and restores the skills of the job agent', async () => {
    const agentId = uuidv7()
    const { outputs } = await runScriptedJob(
      { kind: 'consolidate', scope: `agent:${agentId}`, day: '2026-10-01' },
      [
        { name: 'list_skills', arguments: {} },
        { name: 'skill_write', arguments: deploy },
        { name: 'list_skills', arguments: {} },
        { name: 'read_skill', arguments: { name: 'deploy' } },
        { name: 'skill_archive', arguments: { name: 'deploy', revision: 1 } },
        { name: 'skill_archive', arguments: { name: 'deploy', revision: 2, restore: true } },
      ],
    )

    expect(outputs[0]).toBe('No skills.')
    expect(outputs[1]).toMatch(/^applied /)
    expect(outputs[2]).toBe('- deploy status=active revision=1: How to deploy')
    expect(outputs[3]).toBe('revision=1\nevidence: entries 4-9\n\nRun the checks, then deploy.')
    expect(outputs[4]).toMatch(/^applied /)
    expect(outputs[5]).toMatch(/^applied /)
    expect(await readSkill(db, agentId, 'deploy')).toMatchObject({
      status: 'active',
      revision: 3,
    })
  })

  it('reports a conflict when archiving at a revision that was not read', async () => {
    const agentId = uuidv7()
    const { outputs } = await runScriptedJob(
      { kind: 'consolidate', scope: `agent:${agentId}`, day: '2026-10-01' },
      [
        { name: 'skill_write', arguments: deploy },
        { name: 'skill_archive', arguments: { name: 'deploy', revision: 5 } },
      ],
    )

    expect(outputs[1]).toMatch(/^conflict/)
    expect(await readSkill(db, agentId, 'deploy')).toMatchObject({ status: 'active' })
  })

  it('reports a skill that does not exist', async () => {
    const { outputs } = await runScriptedJob(
      { kind: 'consolidate', scope: `agent:${uuidv7()}`, day: '2026-10-01' },
      [{ name: 'read_skill', arguments: { name: 'missing' } }],
    )

    expect(outputs[0]).toContain('No skill missing')
  })

  it('refuses every skill tool outside a consolidate job of an agent scope', async () => {
    const sourceAgentId = uuidv7()
    const { outputs } = await runScriptedJob(
      {
        kind: 'remember',
        sourceAgentId,
        content: 'Keep a deploy skill',
        sourceEntries: { from: 1, to: 1 },
      },
      [
        { name: 'list_skills', arguments: {} },
        { name: 'skill_write', arguments: deploy },
      ],
    )

    for (const output of outputs) {
      expect(output).toContain('Skills change only in a consolidate job of an agent scope')
    }
    expect(await readSkill(db, sourceAgentId, 'deploy')).toBeUndefined()
  })
})
