import { browser } from '$app/env'
import { page } from '$app/state'
import { error } from '@sveltejs/kit'
import { decodeAgentId } from '#entities/agent/index.js'
import { warmAgent } from '#widgets/app-shell/index.js'
import type { PageLoad } from '../../../(app)/agents/[id]/$types.ts'

export const load: PageLoad = ({ params }) => {
  const agentId = decodeAgentId(params.id)
  if (!agentId) error(404, 'エージェントが見つかりません')
  if (browser && page.route.id !== null)
    warmAgent(agentId, page.params.id === undefined ? undefined : decodeAgentId(page.params.id))
  return { agentId }
}
