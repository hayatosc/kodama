import { obj, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolRegistration } from '@earendil-works/pi-durable'
import { MEMORY_AGENT_NAME } from '../../memory/jobs.ts'
import { memoryDb, readableScopes, RECORD_KINDS } from '../../memory/store/db.ts'
import { promptRecords } from '../../memory/store/records-db.ts'
import { visibleSkills } from '../../memory/store/skills.ts'
import type { WorkingMemoryDeps } from '../../memory/working/deps.ts'
import { LARGE_TOOL_OUTPUT_BYTES } from '../../../shared/tool-output.ts'
import { skillCursor, skillPage } from './skill-pages.ts'

export function memoryInspectionTools(deps: WorkingMemoryDeps): ToolRegistration[] {
  return [
    defineTool({
      name: 'memory_list',
      outputLimits: { maxBytes: LARGE_TOOL_OUTPUT_BYTES },
      description:
        'List up to ten high-priority active memories visible to this agent. Use memory_search for a specific topic.',
      replay: 'safe',
      parameters: obj({}, { open: true }),
      execute: async () => {
        const scopes = readableScopes(
          deps.agentId(),
          await deps.sharedSpaces(),
          deps.workspaceId?.(),
        )
        deps.checkToolCall?.()
        const records = await promptRecords(
          memoryDb(deps.env.MEMORY_DB),
          deps.agentId(),
          scopes,
          scopes,
          10,
          RECORD_KINDS,
        )
        const memories = records.map(
          ({ id, kind, content, origin, revision, observedAt, updatedAt }) => ({
            id,
            kind,
            content,
            origin,
            revision,
            observedAt,
            updatedAt,
          }),
        )
        return { output: [{ type: 'text', text: JSON.stringify({ memories }) }] }
      },
    }),
    defineTool({
      name: 'list_skills',
      description:
        'List currently visible skill names and descriptions. Pass nextCursor as cursor to continue. Use skill_read for the procedure.',
      replay: 'safe',
      parameters: obj({ cursor: skillCursor }, { open: true }),
      execute: async ({ cursor }) => {
        const skills = await visibleSkills(memoryDb(deps.env.MEMORY_DB), deps.agentId())
        const page = skillPage(
          cursor ? skills.filter(({ name }) => name.localeCompare(cursor) > 0) : skills,
        )
        return { output: [{ type: 'text', text: JSON.stringify(page) }] }
      },
    }),
    defineTool({
      name: 'memory_job_status',
      description:
        'Check this agent’s asynchronous remember job by jobId. Only a settled persisted outcome confirms a write. Do not poll in a tight loop.',
      replay: 'safe',
      parameters: obj({ jobId: str({ pattern: '^[a-f0-9]{64}$' }) }, { open: true }),
      execute: async ({ jobId }) => {
        const job = await deps.env.AGENTS.getByName(MEMORY_AGENT_NAME).jobStatus(
          jobId,
          deps.agentId(),
        )
        return { output: [{ type: 'text', text: JSON.stringify(job ?? { status: 'not_found' }) }] }
      },
    }),
  ]
}
