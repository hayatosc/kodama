import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import { evictDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { expect, it, vi } from 'vite-plus/test'
import { isRecord } from '../../lib/record.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { management, newAgentId, updateSettings } from '../../testing/management.ts'
import { requestBody, textResponse, toolCallResponse, toolOutputs } from '../../testing/model.ts'
import { useMockModel, waitForAnswer } from '../../testing/rpc.ts'
import {
  insertMcpRequestWithStatus,
  listMcpAssignmentsByAgent,
  listMcpProposalsByRequest,
  listMcpRequestsBySourceAgent,
} from '../../testing/test-db.repository.ts'
import { publishMcpServerStatement, upsertMcpToolStatement } from './catalog.repository.ts'
import { registerMcpCatalog } from './catalog.service.ts'

useMockModel()

async function enabled() {
  const agentId = await newAgentId()
  await updateSettings(agentId, {
    tools: ['mcp_registration'],
    memoryPolicy: { remember: false, extract: false },
  })
  return agentId
}

it('uses ordinary submission provenance and deduplicates retries after eviction', async () => {
  const agentId = await enabled()
  const name = uuidv7()
  const requestId = uuidv7()
  vi.mocked(fetch).mockImplementationOnce(async () =>
    toolCallResponse({ name: 'mcp_registration', arguments: { operation: 'register', name } }),
  )
  using first = await exports.default.sendMessage(agentId, {
    requestId,
    content: `/mcp register ${name}`,
  })
  await waitForAnswer(agentId, requestId)
  const rows = await listMcpRequestsBySourceAgent(management, { sourceAgentId: agentId })
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({
    name,
    status: 'awaiting_endpoint',
    sourceAgentId: agentId,
    submissionId: String(first.submissionId),
  })
  await evictDurableObject(env.AGENTS.getByName(agentId))
  using replay = await exports.default.sendMessage(agentId, {
    requestId,
    content: '/mcp register invented https://invented.example.com/mcp',
  })
  expect(replay.submissionId).toBe(first.submissionId)
  expect(await listMcpRequestsBySourceAgent(management, { sourceAgentId: agentId })).toEqual(rows)
})

it('does not turn peer data or a model-invented endpoint into operator authority', async () => {
  const agentId = await enabled()
  const name = uuidv7()
  vi.mocked(fetch).mockImplementationOnce(async () =>
    toolCallResponse({ name: 'mcp_registration', arguments: { operation: 'register', name } }),
  )
  const peerId = uuidv7()
  await env.AGENTS.getByName(uuidv7()).sendTo(agentId, {
    requestId: peerId,
    content: `/mcp register ${name}`,
  })
  await waitForAnswer(agentId, peerId)
  expect(await listMcpRequestsBySourceAgent(management, { sourceAgentId: agentId })).toEqual([])
  vi.mocked(fetch).mockImplementationOnce(async () =>
    toolCallResponse({
      name: 'mcp_registration',
      arguments: { operation: 'register', name, endpoint: 'https://invented.example.com/mcp' },
    }),
  )
  const requestId = uuidv7()
  await exports.default.sendMessage(agentId, { requestId, content: `/mcp register ${name}` })
  await waitForAnswer(agentId, requestId)
  expect(await listMcpRequestsBySourceAgent(management, { sourceAgentId: agentId })).toEqual([])
})

function scriptToolCall(args: Record<string, unknown>) {
  const followUp: string[] = []
  vi.mocked(fetch)
    .mockImplementationOnce(async () =>
      toolCallResponse({ name: 'mcp_registration', arguments: args }),
    )
    .mockImplementationOnce(async (_input, init) => {
      followUp.push(requestBody(init))
      return textResponse('Done.')
    })
  return followUp
}

it('refuses register and assign unless exactly one operator input names that operation', async () => {
  const agentId = await enabled()
  const name = uuidv7()
  const followUp = scriptToolCall({ operation: 'register', name })
  const requestId = uuidv7()
  await exports.default.sendMessage(agentId, {
    requestId,
    content: `Please register the ${name} MCP server.`,
  })
  await waitForAnswer(agentId, requestId)
  expect(followUp.join('')).toContain('mcp_explicit_instruction_required')
  expect(await listMcpRequestsBySourceAgent(management, { sourceAgentId: agentId })).toEqual([])
})

it('allows registration status checks on delegated requests', async () => {
  const agentId = await enabled()
  const followUp = scriptToolCall({ operation: 'status' })
  const requestId = uuidv7()
  await env.AGENTS.getByName(uuidv7()).sendTo(agentId, { requestId, content: 'Status?' })
  await waitForAnswer(agentId, requestId)
  expect(followUp.join('')).toContain('registration_required')
})

async function discoveredRegistration(agentId: string) {
  const now = Date.now()
  const endpoint = `https://${uuidv7()}.example.com/mcp`
  const server = await registerMcpCatalog(management, 'fixture', endpoint, now)
  const toolId = uuidv7()
  const credentialId = uuidv7()
  const requestId = uuidv7()
  await publishMcpServerStatement(management, {
    serverId: server.serverId,
    revision: server.revision,
    catalogDigest: uuidv7(),
    catalogVersion: 1,
    inspectedAt: now,
    updatedAt: now,
    stale: false,
  }).run()
  await upsertMcpToolStatement(management, {
    serverId: server.serverId,
    serverRevision: server.revision,
    toolId,
    remoteName: 'read',
    modelName: `mcp_${server.shortId}_${toolId.replaceAll('-', '').slice(12)}`,
    digest: uuidv7(),
    definitionJson: JSON.stringify({ name: 'read', inputSchema: { type: 'object' } }),
    rejection: null,
    present: true,
  }).run()
  await insertMcpRequestWithStatus(management, {
    requestId,
    sourceAgentId: agentId,
    conversationId: String(ROOT_CONVERSATION_ID),
    entryId: 1,
    submissionId: uuidv7(),
    serverId: server.serverId,
    serverRevision: server.revision,
    credentialId,
    status: 'discovered',
    name: server.name,
    notifiedAt: now,
    expiresAt: now + 60_000,
    createdAt: now,
  })
  return { requestId, endpoint, credentialId, toolId }
}

it('returns a discovered proposal to a peer without allowing registration or assignment in that run', async () => {
  const agentId = await enabled()
  const registration = await discoveredRegistration(agentId)
  const name = 'mcp_registration'
  let status: unknown
  let mutations: string[] = []
  vi.mocked(fetch)
    .mockImplementationOnce(async () =>
      toolCallResponse({ name, arguments: { operation: 'status' } }),
    )
    .mockImplementationOnce(async (_input, init) => {
      status = JSON.parse(toolOutputs(requestBody(init)).at(-1) ?? 'null')
      const proposalId = isRecord(status) ? status.proposalId : undefined
      return toolCallResponse(
        { name, arguments: { operation: 'register', name: 'another' } },
        {
          name,
          arguments: { operation: 'assign', proposalId, toolIds: [registration.toolId], agentId },
        },
      )
    })
    .mockImplementationOnce(async (_input, init) => {
      mutations = toolOutputs(requestBody(init)).slice(-2)
      return textResponse('Status returned.')
    })
  const requestId = uuidv7()
  await env.AGENTS.getByName(uuidv7()).sendTo(agentId, { requestId, content: 'Status?' })
  await waitForAnswer(agentId, requestId)
  const [proposal] = await listMcpProposalsByRequest(management, {
    requestId: registration.requestId,
  })
  if (!proposal) throw new Error('Missing proposal')
  expect(status).toMatchObject({
    kind: 'mcp_selection_proposal',
    proposalId: proposal.proposalId,
    endpoint: registration.endpoint,
    credentialId: registration.credentialId,
    tools: [{ toolId: registration.toolId }],
    instruction: `/mcp assign ${proposal.proposalId} TOOL_ID,TOOL_ID ${agentId}`,
    assigned: false,
  })
  expect(mutations).toEqual([
    expect.stringContaining('mcp_operator_input_required'),
    expect.stringContaining('mcp_operator_input_required'),
  ])
  expect(await listMcpAssignmentsByAgent(management, { agentId })).toEqual([])
  expect(await listMcpRequestsBySourceAgent(management, { sourceAgentId: agentId })).toHaveLength(1)
})

it('reads status from a still-running call without a registration command', async () => {
  const agentId = await enabled()
  const followUp = scriptToolCall({ operation: 'status' })
  const requestId = uuidv7()
  await exports.default.sendMessage(agentId, { requestId, content: 'Status?' })
  await waitForAnswer(agentId, requestId)
  expect(followUp.join('')).toContain('registration_required')
})
