import { error } from '@sveltejs/kit'
import { decodeAgentId } from '#shared/lib/agent-id-url.js'
import type { PageLoad } from './$types'

export const load: PageLoad = ({ params }) => {
  const agentId = decodeAgentId(params.id)
  if (!agentId) error(404, 'エージェントが見つかりません')
  return { agentId }
}
