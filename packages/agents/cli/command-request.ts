import type { Command } from './command.ts'

export const LOCAL_WORKER_URL = 'http://127.0.0.1:5173'

export function commandRequest(
  command: Exclude<Command, { action: 'help' }>,
  token: string,
  credentialJson?: string,
  artifact?: { filename: string; bytes: Uint8Array },
): { url: string; init: RequestInit } {
  if (command.action === 'mcp') {
    let input: unknown
    try {
      input = command.stdin ? JSON.parse(credentialJson ?? '') : {}
    } catch {
      throw new Error('MCP input must be a JSON object')
    }
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new Error('MCP input must be a JSON object')
    return {
      url: `${LOCAL_WORKER_URL}/cli/mcp/${['client', 'client-loopback', 'initial-token', 'attach', 'auth-status'].includes(command.operation) ? 'auth' : 'manage'}`,
      init: {
        method: 'POST',
        redirect: 'error',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...input,
          operation: command.operation === 'auth-status' ? 'status' : command.operation,
          ...(command.serverId ? { serverId: command.serverId } : {}),
        }),
      },
    }
  }
  if (command.action === 'artifact-upload') {
    if (!artifact) throw new Error('Missing upload bytes')
    const form = new FormData()
    form.set('filename', artifact.filename)
    form.set('mediaType', command.mediaType)
    form.set('file', new Blob([new Uint8Array(artifact.bytes)]))
    return {
      url: `${LOCAL_WORKER_URL}/cli/artifact-upload/${command.agentRef}`,
      init: {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: form,
        redirect: 'error',
      },
    }
  }
  const path =
    'credentialId' in command
      ? `${command.action}/${command.credentialId}`
      : 'agentRef' in command
        ? `${command.action}/${command.agentRef}`
        : command.action === 'credentials/login'
          ? 'credentials/add'
          : command.action
  return {
    url: `${LOCAL_WORKER_URL}/cli/${path}`,
    init: {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body:
        command.action === 'artifact-download' || command.action === 'artifact-delete'
          ? JSON.stringify({ artifactId: command.artifactId })
          : command.action === 'artifact-list'
            ? JSON.stringify({
                ...(command.cursor ? { cursor: command.cursor } : {}),
                ...(command.limit === undefined ? {} : { limit: command.limit }),
              })
            : command.action === 'send'
              ? JSON.stringify(command.message)
              : command.action === 'notifications'
                ? JSON.stringify(command.query)
                : command.action === 'notification-read'
                  ? JSON.stringify(command.request)
                  : command.action === 'create'
                    ? JSON.stringify(command.request)
                    : command.action === 'tools'
                      ? JSON.stringify({
                          tools: command.tools,
                          requestId: command.requestId,
                          expectedVersion: command.expectedVersion,
                        })
                      : credentialJson,
      redirect: 'error',
    },
  }
}
