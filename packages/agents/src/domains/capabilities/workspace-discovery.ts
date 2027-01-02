import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import { bool, int, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { LARGE_TOOL_OUTPUT_BYTES } from '../../shared/tool-output.ts'
import type { WorkspaceDiscoveryQuery } from '../../protocol.ts'

export const WORKSPACE_DISCOVERY_TOOL_NAMES = [
  'discover_workspaces',
  'workspace_overview',
  'workspace_status',
] as const

export type WorkspaceDiscoveryToolName = (typeof WORKSPACE_DISCOVERY_TOOL_NAMES)[number]

export type WorkspaceDiscoveryCall =
  | { tool: 'discover_workspaces'; input: WorkspaceDiscoveryQuery }
  | { tool: 'workspace_overview'; input: { workspaceId: string } }
  | { tool: 'workspace_status'; input: { workspaceId: string } }

export type WorkspaceDiscoveryHandler = (
  call: WorkspaceDiscoveryCall,
  api: ToolExecutionApi,
  context: Context,
) => Promise<string>

const access =
  'Only the active main agent can use this tool, with either all direct operator inputs or all unscheduled delegations, never a mix.'

export function createWorkspaceDiscoveryTools(
  handler?: WorkspaceDiscoveryHandler,
): ToolRegistration[] {
  const run = async (call: WorkspaceDiscoveryCall, api: ToolExecutionApi, context: Context) => {
    if (!handler) throw new Error('Workspace discovery is unavailable in this runtime')
    return { output: [{ type: 'text' as const, text: await handler(call, api, context) }] }
  }
  return [
    defineTool({
      name: 'discover_workspaces',
      description: `Find Workspaces by bounded name search and status. ${access} waiting=true returns active workspaces with running turns or unread room activity; it does not indicate approvals or required operator action. Returns names, goals, members, recent activity timestamps, links and freshness; never full transcripts or private memories.`,
      replay: 'safe',
      outputLimits: { maxBytes: LARGE_TOOL_OUTPUT_BYTES },
      parameters: obj({
        query: opt(str({ minLength: 1, maxLength: 100 })),
        status: opt(oneOf(['active', 'archived'])),
        waiting: opt(bool()),
        cursor: opt(str({ minLength: 1, maxLength: 200 })),
        limit: opt(int({ minimum: 1, maximum: 20 })),
      }),
      execute: (args, api, context) =>
        run({ tool: 'discover_workspaces', input: args }, api, context),
    }),
    defineTool({
      name: 'workspace_overview',
      description: `Read a bounded overview of one Workspace: goals, members, recent topic excerpts, room-scope decisions, status, link and freshness. ${access} No full transcripts or private member/shared memories.`,
      replay: 'safe',
      outputLimits: { maxBytes: LARGE_TOOL_OUTPUT_BYTES },
      parameters: obj({ workspaceId: str({ minLength: 1, maxLength: 100 }) }),
      execute: (args, api, context) =>
        run({ tool: 'workspace_overview', input: args }, api, context),
    }),
    defineTool({
      name: 'workspace_status',
      description: `Read the current status and freshness of one Workspace: active or archived, working state, active turn count, last message sequence and link. ${access}`,
      replay: 'safe',
      outputLimits: { maxBytes: LARGE_TOOL_OUTPUT_BYTES },
      parameters: obj({ workspaceId: str({ minLength: 1, maxLength: 100 }) }),
      execute: (args, api, context) => run({ tool: 'workspace_status', input: args }, api, context),
    }),
  ]
}
