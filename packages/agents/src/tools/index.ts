/**
 * The registry of tools agents can enable by name. Memory tools are not here: every working agent
 * gets them through its memory extension.
 *
 * @module
 */
import type { ToolRegistration } from '@earendil-works/pi-durable'
import { createCodeTool } from './code/execute.ts'
import type { CodeCall } from './code/execute.ts'
import { createMcpRegistrationTool } from '../mcp/registration/chat-tool.ts'
import type { McpRegistrationCall } from '../mcp/registration/chat-tool.ts'
import { createArtifactTools } from './artifacts.ts'
import type { ArtifactCall } from './artifacts.ts'
import { createContactAgentTool, createContactReadTools } from './contact.ts'
import type { ContactAgent } from './contact.ts'
import { createCreateAgentTool } from './create-agent.ts'
import type { CreateAgentCall } from './create-agent.ts'
import { createWebSearchTool } from './web/search.ts'
import type { WebCall } from './web/search.ts'
import { createWebFetchTool } from './web/fetch.ts'
import { currentTimeTool } from './current-time.ts'
import { createOutboxTool } from './outbox.ts'
import type { OutboxSend } from './outbox.ts'
import { createScheduleTools } from './scheduled-tasks.ts'
import type { ScheduleTools } from './scheduled-tasks.ts'

/** Every registered tool. Add a tool here; each agent enables an explicit subset by name. */
export const agentTools: readonly ToolRegistration[] = createAgentTools()

/** Bind runtime-only delivery while retaining the same opt-in names and schemas. */
export function createAgentTools(
  contact?: ContactAgent,
  web?: WebCall,
  schedule?: ScheduleTools,
  code?: CodeCall,
  artifacts?: ArtifactCall,
  mcpRegistration?: McpRegistrationCall,
  outbox?: OutboxSend,
  createAgent?: CreateAgentCall,
): ToolRegistration[] {
  return [
    currentTimeTool,
    createCodeTool(code),
    ...createArtifactTools(artifacts),
    createMcpRegistrationTool(mcpRegistration),
    createContactAgentTool(contact),
    ...createContactReadTools(contact),
    createWebSearchTool(web),
    createWebFetchTool(web),
    ...createScheduleTools(schedule),
    createOutboxTool(outbox),
    createCreateAgentTool(createAgent),
  ]
}

const toolsByName = new Map(agentTools.map((tool) => [tool.name, tool]))

/** Whether a tool with this name is registered. */
export function isRegisteredTool(name: string): boolean {
  return toolsByName.has(name)
}

/**
 * The registered tools with these names, in the same order.
 *
 * @throws {@link TypeError} When a name is not registered.
 */
export function resolveTools(names: readonly string[]): ToolRegistration[] {
  return names.map((name) => {
    const tool = toolsByName.get(name)
    if (!tool) throw new TypeError(`Unknown tool: ${name}`)
    return tool
  })
}
