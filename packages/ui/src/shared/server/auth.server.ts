import { AccessError, authenticate } from '#shared/server/cf-access.js'

/** Allow unauthenticated reads only on the public OAuth Client ID Metadata Document route. */
export function isPublicMcpMetadataRequest(request: Request, url: URL): boolean {
  return (
    (request.method === 'GET' || request.method === 'HEAD') &&
    url.pathname === '/oauth/mcp-client.json'
  )
}

/** Enforce Cloudflare Access for every route except the public MCP client metadata document. */
export async function authenticateHookRequest(
  event: { request: Request; url: URL; locals: Partial<App.Locals> },
  resolve: () => Promise<Response> | Response,
  settings: { teamDomain: string; audience: string } | undefined,
  options: { dev: boolean },
): Promise<Response> {
  if (isPublicMcpMetadataRequest(event.request, event.url)) {
    return resolve()
  }
  try {
    event.locals.operator = await authenticate(event.request, settings, options)
  } catch (failure) {
    if (failure instanceof AccessError) return new Response(failure.message, { status: 403 })
    throw failure
  }
  return resolve()
}
