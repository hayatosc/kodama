import { error } from '@sveltejs/kit'
import * as v from 'valibot'
import { agentService } from '#shared/server/agent-service.server.js'
import { attempt } from '#shared/server/attempt.server.js'
import { readUpload } from '#shared/server/upload.server.js'
import type { RequestHandler } from './$types'

const Upload = v.object({
  id: v.pipe(v.string(), v.uuid()),
  requestId: v.pipe(v.string(), v.uuid()),
  filename: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(255)),
  mediaType: v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
  bytes: v.instance(Uint8Array),
})

export const POST: RequestHandler = async ({ params, request, url }) => {
  const input = v.safeParse(Upload, {
    id: params.id,
    requestId: url.searchParams.get('request'),
    ...(await readUpload(request, url)),
  })
  if (!input.success) error(400, 'invalid_request')
  const { id, ...file } = input.output
  return Response.json(await attempt(() => agentService().uploadWorkspaceFile(id, file)))
}
