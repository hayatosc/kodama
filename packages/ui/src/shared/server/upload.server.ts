import { MAX_ARTIFACT_BYTES } from '@kodama/agents/events'
import { error } from '@sveltejs/kit'

export const UPLOAD_TYPE = 'application/octet-stream'

/** Reads a file sent as the plain request body, named by the query. */
export async function readUpload(request: Request, url: URL) {
  // A type outside the CORS safelist cannot be sent from another site without a preflight.
  if (request.headers.get('content-type') !== UPLOAD_TYPE) error(415, 'invalid_request')
  if (Number(request.headers.get('content-length') ?? 0) > MAX_ARTIFACT_BYTES)
    error(413, 'file_too_large')
  const bytes = new Uint8Array(await request.arrayBuffer())
  if (bytes.byteLength > MAX_ARTIFACT_BYTES) error(413, 'file_too_large')
  return {
    filename: url.searchParams.get('name') ?? '',
    mediaType: url.searchParams.get('type') || UPLOAD_TYPE,
    bytes,
  }
}
