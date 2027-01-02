import * as v from 'valibot'
import { ArtifactUploadSchema } from '../src/protocol/validation/artifacts.ts'
import { RequestIdSchema } from '../src/protocol/validation/common.ts'
import { ExtensionIdSchema, ExtensionPageSchema } from '../src/protocol/validation/extensions.ts'
import {
  NotificationQuerySchema,
  NotificationReadSchema,
} from '../src/protocol/validation/notifications.ts'
import { MAX_ARTIFACT_BYTES } from '../src/protocol/artifacts.ts'
import type AgentService from '../src/entrypoints/worker.ts'
import { isUuid } from '../src/shared/uuid.ts'
import {
  parseAgentId,
  parseAgentRef,
  CreateAgentSchema,
} from '../src/protocol/validation/agents.ts'
import { parseMessage } from '../src/protocol/validation/chat.ts'
import { parseInput } from '../src/protocol/validation/common.ts'
import { readMcpInput } from './mcp-input.ts'
import { credentialResponse } from './credentials.ts'

type Service = Pick<
  AgentService,
  | 'send'
  | 'attention'
  | 'snapshot'
  | 'cancel'
  | 'uploadArtifact'
  | 'listArtifacts'
  | 'downloadArtifact'
  | 'deleteArtifact'
  | 'notifications'
  | 'readNotification'
>
async function uploadForm(request: Request): Promise<FormData> {
  if (!request.body) throw new TypeError('Missing upload body')
  const reader = request.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > MAX_ARTIFACT_BYTES + 64 * 1024) throw new TypeError('Upload exceeds 10 MiB')
      chunks.push(new Uint8Array(chunk.value))
    }
  } finally {
    await reader.cancel()
  }
  return new Response(new Blob(chunks), { headers: request.headers }).formData()
}

type Management = Pick<
  AgentService,
  | 'seed'
  | 'getInstallationId'
  | 'resolveAgent'
  | 'listAgents'
  | 'createAgent'
  | 'configHistory'
  | 'getConfig'
  | 'updateConfig'
  | 'putCredential'
  | 'listCredentials'
  | 'revokeCredential'
  | 'pauseAgent'
  | 'resumeAgent'
  | 'archiveAgent'
  | 'restoreAgent'
  | 'deleteAgent'
  | 'consistencyReport'
  | 'checkConsistency'
>

async function agentIdOf(management: Management, ref: string): Promise<string> {
  if (isUuid(ref)) return ref
  return (await management.resolveAgent(ref)).agentId
}

function sameSecret(given: string, expected: string): boolean {
  const encoder = new TextEncoder()
  const a = encoder.encode(given)
  const b = encoder.encode(expected)
  return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b)
}

export async function handleCli(
  request: Request,
  token: string,
  service: Service,
  management: Management & Partial<Pick<AgentService, 'mcpManage' | 'mcpAuth'>>,
): Promise<Response> {
  if (!token || !sameSecret(request.headers.get('authorization') ?? '', `Bearer ${token}`)) {
    return new Response('Unauthorized', { status: 401 })
  }
  if (request.method !== 'POST') return new Response('Use POST', { status: 405 })
  const [, prefix, action, rawAgentRef, credentialId] = new URL(request.url).pathname.split('/')
  if (prefix !== 'cli') return new Response('Not found', { status: 404 })
  try {
    if (action === 'mcp') {
      try {
        if (!request.body) throw new Error('Missing MCP body')
        const input: unknown = JSON.parse(await readMcpInput(request.body))
        if (rawAgentRef === 'manage' && management.mcpManage)
          return Response.json(await management.mcpManage(input))
        if (rawAgentRef === 'auth' && management.mcpAuth)
          return Response.json(await management.mcpAuth(input))
        return new Response('Not found', { status: 404 })
      } catch {
        return Response.json({ error: 'mcp_management_failed' }, { status: 400 })
      }
    }
    if (action === 'credentials')
      return credentialResponse(request, management, rawAgentRef, credentialId)
    if (action === 'seed') return Response.json(await management.seed())
    if (action === 'list') return Response.json(await management.listAgents())
    if (action === 'consistency')
      return Response.json(
        rawAgentRef === 'check'
          ? await management.checkConsistency()
          : ((await management.consistencyReport()) ?? null),
      )
    if (action === 'create') {
      const input = parseInput(
        v.strictObject(v.pick(CreateAgentSchema, ['requestId', 'displayName', 'slug']).entries),
        await request.json(),
      )
      return Response.json(
        await management.createAgent({
          requestId: input.requestId,
          displayName: input.displayName,
          ...(input.slug === undefined ? {} : { slug: input.slug }),
        }),
      )
    }
    if (action === 'tools') {
      const input = parseInput(
        v.strictObject({
          requestId: RequestIdSchema,
          tools: v.array(v.string()),
          expectedVersion: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
        }),
        await request.json(),
      )
      const agentId =
        input.expectedVersion === undefined
          ? await agentIdOf(management, parseAgentRef(rawAgentRef))
          : parseAgentId(rawAgentRef)
      const base =
        input.expectedVersion === undefined
          ? await management.getConfig(agentId)
          : (
              await management.configHistory(agentId, {
                before: input.expectedVersion + 1,
                limit: 1,
              })
            )[0]
      if (!base || (input.expectedVersion !== undefined && base.version !== input.expectedVersion))
        throw new TypeError('Unknown expected configuration version')
      return Response.json(
        await management.updateConfig(agentId, {
          requestId: input.requestId,
          expectedVersion: base.version,
          settings: { ...base.settings, tools: input.tools },
        }),
      )
    }
    const agentId = await agentIdOf(management, parseAgentRef(rawAgentRef))
    if (action === 'attention') return Response.json(await service.attention(agentId))
    if (action === 'artifact-upload') {
      const form = await uploadForm(request)
      const file = form.get('file')
      if (!file || typeof file === 'string') throw new TypeError('Missing artifact bytes')
      const input = parseInput(ArtifactUploadSchema, {
        filename: form.get('filename'),
        mediaType: form.get('mediaType'),
        bytes: new Uint8Array(await file.arrayBuffer()),
      })
      return Response.json(await service.uploadArtifact(agentId, input))
    }
    if (action === 'artifact-list')
      return Response.json(
        await service.listArtifacts(agentId, parseInput(ExtensionPageSchema, await request.json())),
      )
    if (action === 'artifact-download' || action === 'artifact-delete') {
      const { artifactId } = parseInput(
        v.strictObject({ artifactId: ExtensionIdSchema }),
        await request.json(),
      )
      if (action === 'artifact-delete') {
        await service.deleteArtifact(agentId, artifactId)
        return Response.json({ deleted: true })
      }
      const file = await service.downloadArtifact(agentId, artifactId)
      return new Response(new Uint8Array(file.bytes), {
        headers: {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment; filename="artifact"',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; sandbox",
          'cache-control': 'no-store',
        },
      })
    }
    if (action === 'notifications')
      return Response.json(
        await service.notifications(
          agentId,
          parseInput(NotificationQuerySchema, await request.json()),
        ),
      )
    if (action === 'notification-read')
      return Response.json({
        found: await service.readNotification(
          agentId,
          parseInput(NotificationReadSchema, await request.json()),
        ),
      })
    if (action === 'pause') return Response.json(await management.pauseAgent(agentId))
    if (action === 'resume') return Response.json(await management.resumeAgent(agentId))
    if (action === 'archive') return Response.json(await management.archiveAgent(agentId))
    if (action === 'restore') return Response.json(await management.restoreAgent(agentId))
    if (action === 'delete') return Response.json(await management.deleteAgent(agentId))
    if (action === 'snapshot') return Response.json(await service.snapshot(agentId))
    if (action === 'cancel') {
      await service.cancel(agentId)
      return Response.json({ cancelled: true })
    }
    if (action !== 'send') return new Response('Not found', { status: 404 })
    const message = parseMessage(await request.json())
    const stream = await service.send(agentId, message)
    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: error instanceof TypeError || error instanceof SyntaxError ? 400 : 500 },
    )
  }
}
