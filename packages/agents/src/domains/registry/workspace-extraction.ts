import type { AgentEnv } from '../../env.ts'
import { managementDb } from './db.ts'
import { listWorkspaceDirectory } from './workspace.ts'

export async function resumeMemberWorkspaceExtraction(
  env: Pick<AgentEnv, 'MANAGEMENT_DB' | 'AGENTS'>,
  agentId: string,
): Promise<void> {
  const rooms = await listWorkspaceDirectory(managementDb(env.MANAGEMENT_DB), {
    memberAgentId: agentId,
    status: 'active',
  })
  await Promise.all(
    rooms
      .filter((room) => room.status === 'active')
      .map((room) => env.AGENTS.getByName(room.objectName).resumeWorkspaceExtraction(agentId)),
  )
}
