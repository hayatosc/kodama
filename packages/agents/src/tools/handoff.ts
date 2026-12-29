import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import { int, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { LARGE_TOOL_OUTPUT_BYTES } from '../lib/tool-output.ts'
import type { HandoffProposalInput } from '../protocol.ts'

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
        'Propose opening a Workspace or sending a message to an existing or new Workspace from an operator DM. Not for asking an agent something: when the operator wants a named agent asked or consulted and mentions no Workspace, call contact_agent, once per agent, which needs no card and brings the answer here. When the operator message itself only asks to open one existing Workspace, or gives the exact words to send in quotation marks or after a colon, pass those words unchanged as requestText without a summary: it is carried out at once and the returned state is opened or sent. Otherwise the returned state is proposed, nothing is created or posted yet, and the operator sees a card with buttons: point to the card in one short sentence and never ask them to type the request again. Use open when the operator only wants a Workspace opened or created: nothing is posted to its members. Use send only when the operator has something to tell or ask the members; with newWorkspaceName it creates the Workspace and posts requestText there. For a rewrite, revise the request as instructed and use this tool to propose it again without confirming. Keep the destination unless the operator changes it. Include only the minimal request text and summary needed for the destination; never include private DM history or files.',
      replay: 'safe',
      outputLimits: { maxBytes: LARGE_TOOL_OUTPUT_BYTES },
      parameters: obj({
        action: oneOf(['open', 'send']),
        requestText: str({
          minLength: 1,
          maxLength: 4000,
          description:
            'For send, the message its members will read, never an instruction to create the Workspace. For open, the words of the operator.',
        }),
        summary: opt(str({ maxLength: 1000 })),
        workspaceIds: opt(
          str({
            maxLength: 2000,
            description:
              'Names or IDs of existing active Workspaces, separated by commas. An exact name needs no lookup. Required unless newWorkspaceName is given.',
          }),
        ),
        selectedWorkspaceId: opt(str({ minLength: 1, maxLength: 100 })),
        newWorkspaceName: opt(
          str({
            minLength: 1,
            maxLength: 120,
            description:
              'Name of a Workspace to create, only when the operator asks for a new one. Do not combine with workspaceIds.',
          }),
        ),
        newWorkspaceInstructions: opt(str({ maxLength: 4000 })),
        newWorkspaceMembers: opt(
          str({
            maxLength: 2000,
            description:
              'Names of the agents to add, separated by commas; names in newWorkspaceInstructions add nobody. Include everyone the operator wants to add or ask; an agent name can be an ordinary word such as a role, so look it up with discover_agents when unsure.',
          }),
        ),
      }),
      execute: (args, api, context) => {
        const workspaceIds = args.workspaceIds
          ?.split(',')
          .map((id) => id.trim())
          .filter(Boolean)
        const memberIds = args.newWorkspaceMembers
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
        'Confirm a previously proposed handoff when the operator explicitly asked in this DM to open or send to that destination. Not needed when propose_handoff returned opened or sent. A plain yes is not enough: point to the button on the card instead.',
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
