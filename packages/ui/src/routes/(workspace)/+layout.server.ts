import { readInitial } from '#pages/workspace/index.js'
import { decodeAgentId } from '#shared/lib/agent-id-url.js'
import type { LayoutServerLoad } from './$types'

export const load: LayoutServerLoad = async ({
  isDataRequest,
  params,
  route,
  setHeaders,
  untrack,
}) => {
  if (isDataRequest) return { initial: {} }
  setHeaders({ 'cache-control': 'private, no-store' })
  const workspaceId = untrack(() => params.workspaceId)
  if (workspaceId !== undefined || untrack(() => route.id === '/(workspace)/reviews'))
    return { initial: {} }
  const id = untrack(() => params.id)
  return { initial: await readInitial(id === undefined ? undefined : decodeAgentId(id)) }
}
