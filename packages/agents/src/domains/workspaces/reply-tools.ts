import type { Tool, ToolCall } from '@earendil-works/pi-ai'
import { memoryDb, readableScopes } from '../memory/store/db.ts'
import { searchMemory } from '../memory/store/search.ts'
import { useSkill } from '../memory/store/skills.ts'
import { isSkillName } from '../memory/skills.ts'
import { skillText } from '../capabilities/memory/skill-pages.ts'
import type { AgentSettings } from '../../protocol.ts'
import { workspaceObjectName } from '../../protocol/object-names.ts'
import { sliceCodePoints } from '../../shared/slice-code-points.ts'
import { toolSettings } from '../agent/runtime/config-apply.ts'
import { toolRefusal } from '../agent/runtime/guard.ts'
import type { WorkspaceReplyDeps } from './reply-deps.ts'

const MAX_TOOL_RESULT_CHARS = 4_000

export function shortReplyToolAllowed(settings: AgentSettings, name: string): boolean {
  const policy = settings.toolPolicy?.[name]
  return (
    policy !== 'ask' && policy !== 'deny' && toolRefusal(settings, name, 'working') === undefined
  )
}

export function memorySearchToolDefinition(): Tool {
  return {
    name: 'memory_search',
    description:
      'Search your long-term memory, the shared memory, and this Workspace memory for facts, instructions, and events saved earlier.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', minLength: 1, maxLength: 500 } },
      required: ['query'],
      additionalProperties: false,
    },
  }
}

export function skillReadToolDefinition(): Tool {
  return {
    name: 'skill_read',
    description:
      'Read a listed skill by name. Follow continuation offsets until the procedure is complete.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 64 },
        offset: { type: 'integer', minimum: 0 },
      },
      required: ['name'],
      additionalProperties: false,
    },
  }
}

function stringArgument(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  if (typeof value !== 'string') throw new TypeError(`${key} must be a string`)
  return value
}

function boundedToolResult(text: string): string {
  if (text.length <= MAX_TOOL_RESULT_CHARS) return text
  return `${sliceCodePoints(text, 0, MAX_TOOL_RESULT_CHARS)}\n… (truncated)`
}

export async function executeShortReplyTool(
  deps: WorkspaceReplyDeps,
  settings: AgentSettings,
  agentId: string,
  workspaceId: string,
  turnId: string,
  call: ToolCall,
): Promise<string> {
  const workspace = deps.env.AGENTS.getByName(workspaceObjectName(workspaceId))
  if (!(await workspace.workspaceTurnEligible(turnId, agentId))) {
    throw new Error('workspace_turn_inactive')
  }
  const current = toolSettings(deps.storage) ?? settings
  if (call.name === 'memory_search') {
    if (!shortReplyToolAllowed(current, 'memory_search')) throw new Error('tool_disabled')
    const query = stringArgument(call.arguments, 'query')
    const records = (
      await searchMemory(memoryDb(deps.env.MEMORY_DB), {
        query,
        scopes: readableScopes(
          agentId,
          settings.sharedSpaces.filter((space) => current.sharedSpaces.includes(space)),
          workspaceId,
        ),
        forAgent: agentId,
        now: Date.now(),
        limit: 20,
      })
    )
      .filter((record) => record.kind !== 'task')
      .slice(0, 10)
    if (!(await workspace.workspaceTurnEligible(turnId, agentId))) {
      throw new Error('workspace_turn_inactive')
    }
    return boundedToolResult(
      records.length === 0
        ? 'No matching memory.'
        : records.map((record) => `- [${record.kind}] ${record.content}`).join('\n'),
    )
  }
  if (call.name === 'skill_read') {
    if (!shortReplyToolAllowed(current, 'skill_read')) throw new Error('tool_disabled')
    const name = stringArgument(call.arguments, 'name')
    const offsetValue = call.arguments['offset']
    const offset =
      typeof offsetValue === 'number' && Number.isInteger(offsetValue) && offsetValue >= 0
        ? offsetValue
        : 0
    const body = isSkillName(name)
      ? await useSkill(memoryDb(deps.env.MEMORY_DB), agentId, name, Date.now())
      : undefined
    if (body === undefined) throw new Error(`No skill named ${name}`)
    if (!(await workspace.workspaceTurnEligible(turnId, agentId))) {
      throw new Error('workspace_turn_inactive')
    }
    return boundedToolResult(skillText(body, offset))
  }
  throw new Error(`tool_not_available: ${call.name}`)
}
