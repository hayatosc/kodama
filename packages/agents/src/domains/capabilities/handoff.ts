import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import { int, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { LARGE_TOOL_OUTPUT_BYTES } from '../../shared/tool-output.ts'
import type { HandoffProposalInput } from '../../protocol.ts'

export type HandoffToolCall =
  | { tool: 'propose_handoff'; input: HandoffProposalInput }
  | { tool: 'confirm_handoff'; input: { handoffKey: string; expectedRevision?: number } }
  | { tool: 'list_handoffs'; input: Record<string, never> }

export type HandoffToolHandler = (
  call: HandoffToolCall,
  api: ToolExecutionApi,
  context: Context,
) => Promise<string>

export function createHandoffTools(handler?: HandoffToolHandler): ToolRegistration[] {
  const run = async (call: HandoffToolCall, api: ToolExecutionApi, context: Context) => {
    if (!handler) throw new Error('Workspace handoff is unavailable in this runtime')
    return { output: [{ type: 'text' as const, text: await handler(call, api, context) }] }
  }
  return [
    defineTool({
      name: 'propose_handoff',
      description:
        'Propose opening a Workspace or sending a message to an existing or new Workspace from an operator DM. This only creates a proposal; it does not create a room or post anything until confirmed. For a rewrite, revise the request as instructed and use this tool to propose it again without confirming. Keep the destination unless the operator changes it. Include only the minimal request text and summary needed for the destination; never include private DM history or files.',
      replay: 'safe',
      outputLimits: { maxBytes: LARGE_TOOL_OUTPUT_BYTES },
      parameters: obj({
        action: oneOf(['open', 'send']),
        requestText: str({ minLength: 1, maxLength: 4000 }),
        summary: opt(str({ maxLength: 1000 })),
        workspaceIds: opt(str({ maxLength: 2000 })),
        selectedWorkspaceId: opt(str({ minLength: 1, maxLength: 100 })),
        newWorkspaceName: opt(str({ minLength: 1, maxLength: 120 })),
        newWorkspaceInstructions: opt(str({ maxLength: 4000 })),
        newWorkspaceMemberIds: opt(str({ maxLength: 2000 })),
      }),
      execute: (args, api, context) => {
        const workspaceIds = args.workspaceIds
          ?.split(',')
          .map((id) => id.trim())
          .filter(Boolean)
        const memberIds = args.newWorkspaceMemberIds
          ?.split(',')
          .map((id) => id.trim())
          .filter(Boolean)
        const newWorkspace =
          args.newWorkspaceName === undefined
            ? undefined
            : {
                name: args.newWorkspaceName,
                ...(args.newWorkspaceInstructions === undefined
                  ? {}
                  : { instructions: args.newWorkspaceInstructions }),
                ...(memberIds === undefined ? {} : { memberIds }),
              }
        return run(
          {
            tool: 'propose_handoff',
            input: {
              action: args.action,
              requestText: args.requestText,
              ...(args.summary === undefined ? {} : { summary: args.summary }),
              ...(workspaceIds === undefined ? {} : { workspaceIds }),
              ...(args.selectedWorkspaceId === undefined
                ? {}
                : { selectedWorkspaceId: args.selectedWorkspaceId }),
              ...(newWorkspace === undefined ? {} : { newWorkspace }),
            },
          },
          api,
          context,
        )
      },
    }),
    defineTool({
      name: 'confirm_handoff',
      description:
        'Confirm a previously proposed handoff when the operator explicitly asked in this DM to open or send to that destination. Fails without a matching proposal and explicit directive.',
      replay: 'safe',
      outputLimits: { maxBytes: LARGE_TOOL_OUTPUT_BYTES },
      parameters: obj({
        handoffKey: str({ minLength: 1, maxLength: 500 }),
        expectedRevision: opt(int({ minimum: 1 })),
      }),
      execute: (args, api, context) =>
        run(
          {
            tool: 'confirm_handoff',
            input: {
              handoffKey: args.handoffKey,
              ...(args.expectedRevision === undefined
                ? {}
                : { expectedRevision: args.expectedRevision }),
            },
          },
          api,
          context,
        ),
    }),
    defineTool({
      name: 'list_handoffs',
      description: 'List handoff proposals and receipts for the current operator DM request.',
      replay: 'safe',
      outputLimits: { maxBytes: LARGE_TOOL_OUTPUT_BYTES },
      parameters: obj({}),
      execute: (_args, api, context) => run({ tool: 'list_handoffs', input: {} }, api, context),
    }),
  ]
}
