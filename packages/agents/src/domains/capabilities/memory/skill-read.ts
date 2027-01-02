import { obj, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolRegistration } from '@earendil-works/pi-durable'
import { isSkillName } from '../../memory/skills.ts'
import { memoryDb } from '../../memory/store/db.ts'
import { useSkill } from '../../memory/store/skills.ts'
import type { WorkingMemoryDeps } from '../../memory/working/deps.ts'
import { skillOffset, skillText } from './skill-pages.ts'

export function skillReadTool(deps: WorkingMemoryDeps): ToolRegistration {
  return defineTool({
    name: 'skill_read',
    description:
      'Read a listed skill by name. Follow continuation offsets until the procedure is complete.',
    parameters: obj(
      { name: str({ minLength: 1, maxLength: 64 }), offset: skillOffset },
      { open: true },
    ),
    replay: 'safe',
    execute: async ({ name, offset }) => {
      const body = isSkillName(name)
        ? await useSkill(
            memoryDb(deps.env.MEMORY_DB),
            deps.agentId(),
            name,
            deps.now?.() ?? Date.now(),
          )
        : undefined
      if (body === undefined) throw new Error(`No skill named ${name}`)
      return { output: [{ type: 'text', text: skillText(body, offset) }] }
    },
  })
}
