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
import { createFleetTools } from './fleet.ts'
import type { FleetToolHandler } from './fleet.ts'
import {
  createWorkspaceDiscoveryTools,
  type WorkspaceDiscoveryHandler,
} from './workspace-discovery.ts'
import { createHandoffTools, type HandoffToolHandler } from './handoff.ts'
import { createWebSearchTool } from './web/search.ts'
import type { WebCall } from './web/search.ts'
import { createWebFetchTool } from './web/fetch.ts'
import { currentTimeTool } from './current-time.ts'
import { createOutboxTool } from './outbox.ts'
import type { OutboxSend } from './outbox.ts'
import { createScheduleTools } from './scheduled-tasks.ts'
import type { ScheduleTools } from './scheduled-tasks.ts'

export const agentTools: readonly ToolRegistration[] = createAgentTools()

export function createAgentTools(
  contact?: ContactAgent,
  web?: WebCall,
  schedule?: ScheduleTools,
  code?: CodeCall,
  artifacts?: ArtifactCall,
  mcpRegistration?: McpRegistrationCall,
  outbox?: OutboxSend,
  createAgent?: CreateAgentCall,
  fleet?: FleetToolHandler,
  workspaceDiscovery?: WorkspaceDiscoveryHandler,
  handoff?: HandoffToolHandler,
  outboxQuestionOnly = false,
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
    createOutboxTool(outbox, outboxQuestionOnly),
    createCreateAgentTool(createAgent),
    ...createFleetTools(fleet),
    ...createWorkspaceDiscoveryTools(workspaceDiscovery),
    ...createHandoffTools(handoff),
  ]
}

const toolsByName = new Map(agentTools.map((tool) => [tool.name, tool]))

export function isRegisteredTool(name: string): boolean {
  return toolsByName.has(name)
}

export function resolveTools(names: readonly string[]): ToolRegistration[] {
  return names.map((name) => {
    const tool = toolsByName.get(name)
    if (!tool) throw new TypeError(`Unknown tool: ${name}`)
    return tool
  })
}
