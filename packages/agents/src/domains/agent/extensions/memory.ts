import { defineExtension, section } from '@earendil-works/pi-durable'
import type { Extension, Harness } from '@earendil-works/pi-durable'
import type { VisibleSkill } from '../../memory/skills.ts'
import type { VisibleTask } from '../../memory/tasks.ts'
import { storedMemoryText, storedSkills, storedTasks } from '../../memory/working/always-loaded.ts'
import type { WorkingMemoryDeps } from '../../memory/working/deps.ts'
import { currentRunInputs } from '../../../protocol/input-provenance.ts'
import { mutationInputs } from '../approvals/approval-resume.ts'
import {
  consumeMutationApproval,
  mutationApprovalId,
  mutationResume,
  type PermissionDeps,
  wrapToolsWithPermissions,
} from '../approvals/permissions.ts'
import { historySearchTool } from '../../capabilities/memory/history-search.ts'
import { memoryInspectionTools } from '../../capabilities/memory/memory-inspection.ts'
import { memorySearchTool } from '../../capabilities/memory/memory-search.ts'
import { rememberTool } from '../../capabilities/memory/remember.ts'
import { skillReadTool } from '../../capabilities/memory/skill-read.ts'
import { taskReadTool } from '../../capabilities/memory/task-read.ts'
import { taskWriteReceipt, taskWriteTool } from '../../capabilities/memory/task-write.ts'

function skillsText(skills: readonly VisibleSkill[]): string | undefined {
  if (skills.length === 0) return undefined
  return [
    'Skills: procedures saved from earlier work. Before a task one of them covers, read it with skill_read and follow it.',
    ...skills.map((skill) => `- ${skill.name}: ${skill.description}`),
  ].join('\n')
}

function tasksText(tasks: readonly VisibleTask[]): string | undefined {
  if (tasks.length === 0) return undefined
  return [
    'Active tasks: multi-step checkpoints persisted across session resets. Read details with task_read or update progress with task_write.',
    ...tasks.map((task) => `- [${task.status}] ${task.slug} — ${task.title}: ${task.summary}`),
  ].join('\n')
}

export function createWorkingMemoryExtension(
  deps: WorkingMemoryDeps,
  harness: () => Promise<Harness>,
  permissions?: PermissionDeps,
  allowedTools?: ReadonlySet<string>,
): Extension {
  const rawTools = [
    memorySearchTool(deps),
    rememberTool(deps, (api, context) => ({
      async inputs() {
        const active = await harness()
        const current = await currentRunInputs(active, context)
        return mutationInputs(active, context, current, mutationResume(api))
      },
      consumeApproval: mutationApprovalId(api) ? () => consumeMutationApproval(api) : undefined,
    })),
    historySearchTool(deps),
    skillReadTool(deps),
    taskWriteTool(deps, harness),
    taskReadTool(deps),
    ...memoryInspectionTools(deps),
  ]
  const tools =
    allowedTools === undefined ? rawTools : rawTools.filter((tool) => allowedTools.has(tool.name))
  return defineExtension({
    name: 'kodama-memory',
    tools: permissions
      ? wrapToolsWithPermissions(tools, {
          ...permissions,
          taskWriteReceipt: (slug, taskId) => taskWriteReceipt(deps, slug, taskId),
        })
      : tools,
    sections: [
      section('memory', async () => {
        const text = await storedMemoryText(deps)
        return text.length === 0 ? undefined : text
      }),
      section('skills', async () => skillsText(await storedSkills(deps))),
      section('tasks', async () => tasksText(await storedTasks(deps))),
    ],
  })
}
