import { defineExtension, section } from '@earendil-works/pi-durable'
import type { Extension, Harness } from '@earendil-works/pi-durable'
import type { VisibleSkill } from '../memory/skills.ts'
import type { VisibleTask } from '../memory/tasks.ts'
import {
  storedMemoryText,
  storedSkills,
  storedTasks,
} from '../memory/working/always-loaded.service.ts'
import type { WorkingMemoryDeps } from '../memory/working/deps.ts'
import { recentOutboxSummaries } from './notifications.service.ts'
import { wrapToolsWithPermissions } from './permissions.service.ts'
import type { PermissionDeps } from './permissions.service.ts'
import {
  historySearchTool,
  memorySearchTool,
  memoryInspectionTools,
  rememberTool,
  skillReadTool,
  taskReadTool,
  taskWriteReceipt,
  taskWriteTool,
} from '../tools/memory/working.ts'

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
    'Active tasks: multi-step checkpoints and the running records of the user, persisted across session resets. Read details with task_read or update them with task_write.',
    ...tasks.map((task) => `- [${task.status}] ${task.slug} — ${task.title}: ${task.summary}`),
  ].join('\n')
}

function outboxText(
  items: readonly { seq: number; summary: string; createdAt: number }[],
): string | undefined {
  if (items.length === 0) return undefined
  return [
    'Recent alerts already sent to the operator (avoid repeating identical alerts):',
    ...items.map((item) => `- (${new Date(item.createdAt).toISOString()}) ${item.summary}`),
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
    rememberTool(deps, harness),
    historySearchTool(deps, harness),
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
      section('recent-outbox', async () =>
        outboxText(recentOutboxSummaries(await deps.local(), 5)),
      ),
    ],
  })
}
