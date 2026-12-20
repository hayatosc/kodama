import { bool, int, obj, opt, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionApi, ToolRegistration } from '@earendil-works/pi-durable'
import { MAX_SKILL_BODY, MAX_SKILL_DESCRIPTION, SKILL_LIST_LIMIT } from '../../../memory/skills.ts'
import {
  listSkills,
  readSkill,
  setSkillStatus,
  writeSkill,
} from '../../../memory/store/skills.service.ts'
import { memoryDb } from '../../../memory/store/db.ts'
import { skillJobContext } from '../../../memory/extraction/operations.ts'
import { describe, text } from './common.ts'
import type { MemoryJobDeps } from '../../../memory/extraction/context.ts'
import { toolList } from '../../../lib/tool-output.ts'
import { skillCursor, skillOffset, skillText } from '../skill-pages.ts'

const NAME = str({ pattern: '^[a-z0-9-]{1,64}$' })

export function skillTools(deps: MemoryJobDeps): ToolRegistration[] {
  const db = memoryDb(deps.env.MEMORY_DB)

  return [
    defineTool({
      name: 'list_skills',
      description:
        'List the skills of the agent of a consolidate job, with status and revision. Follow the cursor to continue.',
      parameters: obj({ cursor: skillCursor }, { open: true }),
      replay: 'safe',
      execute: async ({ cursor }) => {
        const { agentId } = await skillJobContext(deps)
        const rows = await listSkills(db, agentId, cursor)
        const listing = toolList(
          rows,
          SKILL_LIST_LIMIT,
          (row) =>
            `- ${row.name} status=${row.status} revision=${row.revision}: ${row.description}`,
          (row) => row.name,
        )
        return text(listing || 'No skills.')
      },
    }),
    defineTool({
      name: 'read_skill',
      description:
        'Read the body and evidence of a skill of the job agent. Follow continuation offsets until complete.',
      parameters: obj({ name: NAME, offset: skillOffset }, { open: true }),
      replay: 'safe',
      execute: async ({ name, offset }) => {
        const { agentId } = await skillJobContext(deps)
        const skill = await readSkill(db, agentId, name)
        if (skill === undefined) throw new Error(`No skill ${name}`)
        return text(
          skillText(
            `revision=${skill.revision}\nevidence: ${skill.evidence}\n\n${skill.body}`,
            offset,
          ),
        )
      },
    }),
    defineTool({
      name: 'skill_write',
      description:
        'Create or overwrite a skill of the job agent: a short description of when to use it, and the steps as Markdown. Pass the revision you read to update; omit it to create.',
      parameters: obj(
        {
          name: NAME,
          description: str({ minLength: 1, maxLength: MAX_SKILL_DESCRIPTION }),
          body: str({ minLength: 1, maxLength: MAX_SKILL_BODY }),
          evidence: str({
            minLength: 1,
            maxLength: 2_000,
            description: 'The entry ranges where the procedure worked, and lessons from failures',
          }),
          revision: opt(int({ minimum: 1 })),
        },
        { open: true },
      ),
      replay: 'safe',
      execute: async (args, api: ToolExecutionApi) => {
        const { agentId, context } = await skillJobContext(deps, api.callId)
        return text(describe(await writeSkill(db, context, { ...args, agentId })))
      },
    }),
    defineTool({
      name: 'skill_archive',
      description:
        'Archive a skill of the job agent at the revision you read, or restore an archived one.',
      parameters: obj(
        {
          name: NAME,
          revision: int({ minimum: 1 }),
          restore: opt(bool()),
        },
        { open: true },
      ),
      replay: 'safe',
      execute: async ({ name, revision, restore }, api: ToolExecutionApi) => {
        const { agentId, context } = await skillJobContext(deps, api.callId)
        const status = restore === true ? 'active' : 'archived'
        return text(
          describe(await setSkillStatus(db, context, { agentId, name, revision, status })),
        )
      },
    }),
  ]
}
