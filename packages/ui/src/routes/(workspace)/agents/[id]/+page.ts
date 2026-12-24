import { browser } from '$app/env'
import { error } from '@sveltejs/kit'
import { readInitial, warmAgent } from '#pages/workspace/index.js'
import { decodeAgentId } from '#shared/lib/agent-id-url.js'
import type { PageLoad } from './$types'

export const load: PageLoad = async ({ params, parent }) => {
  const agentId = decodeAgentId(params.id)
  if (!agentId) error(404, 'エージェントが見つかりません')
  if (browser) {
    warmAgent(agentId)
    return { agentId }
  }
  const { registry } = await parent()
  return { agentId, initial: await readInitial(registry, agentId) }
}
