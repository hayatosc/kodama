import { decodeAgentId } from '#entities/agent/index.js'
import { readInitial } from '#widgets/app-shell/index.js'
import type { LayoutServerLoad } from '../(app)/$types.ts'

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
  if (workspaceId !== undefined || untrack(() => route.id === '/(app)/reviews'))
    return { initial: {} }
  const id = untrack(() => params.id)
  return { initial: await readInitial(id === undefined ? undefined : decodeAgentId(id)) }
}
