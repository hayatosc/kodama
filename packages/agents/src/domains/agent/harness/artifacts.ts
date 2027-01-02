import { artifactReadResult, type ArtifactCall } from '../../capabilities/artifacts.ts'
import { toolPage } from '../../../shared/tool-output.ts'
import { deleteArtifact, downloadArtifact, readArtifacts, uploadArtifact } from '../artifacts.ts'
import { assertAllowed } from '../runtime/guard.ts'
import type { AgentHarnessDeps } from './deps.ts'

export function createArtifactHandler(deps: AgentHarnessDeps): ArtifactCall {
  return async (call) => {
    await deps.harness()
    return deps.serial(async () => {
      assertAllowed(deps.refusal)
      const name = {
        create: 'create_artifact',
        read: 'read_artifact',
        list: 'list_artifacts',
        delete: 'delete_artifact',
      }[call.operation]
      const settings = await deps.toolSettings()
      if (!settings?.tools.includes(name) || settings.toolPolicy?.[name] === 'deny')
        throw new Error('artifacts_disabled')
      const local = await deps.local()
      if (call.operation === 'create') {
        const file = await uploadArtifact(
          local,
          deps.env.ARCHIVE,
          deps.agentId(),
          call.upload,
          (at) => deps.artifactWake(at),
        )
        await deps.onArtifactCreated?.(call.upload, file)
        return { text: JSON.stringify(file), artifacts: [file] }
      }
      if (call.operation === 'read') {
        const workspaceArtifact = await deps.readWorkspaceArtifact?.(call.artifactId)
        return {
          text: artifactReadResult(
            workspaceArtifact ??
              (await downloadArtifact(local, deps.env.ARCHIVE, deps.agentId(), call.artifactId)),
          ),
        }
      }
      if (call.operation === 'list') {
        const { operation: _operation, ...page } = call
        return { text: JSON.stringify(toolPage(readArtifacts(local, page))) }
      }
      await deleteArtifact(local, deps.env.ARCHIVE, deps.agentId(), call.artifactId, (at) =>
        deps.artifactWake(at),
      )
      return { text: JSON.stringify({ deleted: true }) }
    })
  }
}
