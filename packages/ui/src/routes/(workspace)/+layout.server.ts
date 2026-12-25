import { readInitial } from '#pages/workspace/index.js'
import { decodeAgentId } from '#shared/lib/agent-id-url.js'
import type { LayoutServerLoad } from './$types'

export const load: LayoutServerLoad = async ({ isDataRequest, params, setHeaders, untrack }) => {
  if (isDataRequest) return { initial: {} }
  setHeaders({ 'cache-control': 'private, no-store' })
  const workspaceId = untrack(() => params.workspaceId)
  if (workspaceId !== undefined) return { initial: {} }
  const id = untrack(() => params.id)
  return { initial: await readInitial(id === undefined ? undefined : decodeAgentId(id)) }
}
