/** Development-only credential adapter; registration is write-only and errors never echo input. @module */
import type AgentService from '../src/index.ts'
import { parseAgentId } from '../src/validation.ts'

type Management = Pick<
  AgentService,
  'getInstallationId' | 'putCredential' | 'listCredentials' | 'revokeCredential'
>

/** Route credential requests only after the outer adapter has authenticated the request. */
export async function credentialResponse(
  request: Request,
  management: Management,
  action?: string,
  id?: string,
): Promise<Response> {
  try {
    if (action === 'installation')
      return Response.json({ installId: await management.getInstallationId() })
    if (action === 'add') return Response.json(await management.putCredential(await request.json()))
    if (action === 'list') return Response.json(await management.listCredentials())
    if (action !== 'revoke') return new Response('Not found', { status: 404 })
    return Response.json(await management.revokeCredential(parseAgentId(id)))
  } catch {
    return Response.json(
      {
        error: 'Credential operation failed; check the provider, credential and local KEK.',
      },
      { status: 400 },
    )
  }
}
