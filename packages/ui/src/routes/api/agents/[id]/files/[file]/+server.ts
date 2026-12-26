import { error } from '@sveltejs/kit'
import * as v from 'valibot'
import { contentDisposition } from '#shared/lib/content-disposition.js'
import { agentService } from '#shared/server/agent-service.server.js'
import type { RequestHandler } from './$types'

const FileParams = v.object({
  id: v.pipe(v.string(), v.uuid()),
  file: v.pipe(v.string(), v.uuid()),
})

export const GET: RequestHandler = async ({ params }) => {
  const input = v.safeParse(FileParams, params)
  if (!input.success) error(404, 'ファイルが見つかりません')
  const { id, file } = input.output
  let download: Awaited<ReturnType<ReturnType<typeof agentService>['downloadArtifact']>>
  try {
    download = await agentService().downloadArtifact(id, file)
  } catch (failure) {
    if (failure instanceof Error && failure.message.includes('artifact_unavailable'))
      error(404, 'ファイルの保存期限が切れたか、削除されています')
    throw failure
  }
  return new Response(new Uint8Array(download.bytes), {
    headers: {
      'content-type': 'application/octet-stream',
      'content-disposition': contentDisposition(download.filename),
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    },
  })
}
