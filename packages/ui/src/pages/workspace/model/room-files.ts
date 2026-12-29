import { downloadWorkspaceFile, uploadWorkspaceFile } from '../api/workspace.remote.js'
import type { DraftFile } from '#features/compose-message/index.js'
import type { WorkspaceMessageView } from '@kodama/agents/protocol'

const requestIds = new WeakMap<File, string>()

function requestIdOf(file: File): string {
  const known = requestIds.get(file)
  if (known !== undefined) return known
  const id = crypto.randomUUID()
  requestIds.set(file, id)
  return id
}

/** Shares each new file with the room and returns the list with every file uploaded. */
export async function shareRoomFiles(
  workspaceId: string,
  files: readonly DraftFile[],
): Promise<Extract<DraftFile, { artifactId: string }>[]> {
  return Promise.all(
    files.map(async (item) => {
      if ('artifactId' in item) return item
      if ('missing' in item) throw new Error('workspace_file_unavailable')
      const { file, filename, size } = item
      const shared = await uploadWorkspaceFile({
        workspaceId,
        requestId: requestIdOf(file),
        filename,
        mediaType: file.type || 'application/octet-stream',
        bytes: new Uint8Array(await file.arrayBuffer()),
      })
      return { artifactId: shared.fileId, filename, size }
    }),
  )
}

/** Copies files shared in the room into drafts for a direct chat, which cannot open them there. */
export async function roomFilesAsDrafts(
  workspaceId: string,
  files: NonNullable<WorkspaceMessageView['files']>,
): Promise<DraftFile[]> {
  return Promise.all(
    files.map(async ({ fileId, filename }) => {
      const found = await downloadWorkspaceFile({ workspaceId, fileId })
      if (found === null) throw new Error('workspace_file_unavailable')
      const file = new File([new Uint8Array(found.bytes)], filename, { type: found.mediaType })
      return { filename, size: file.size, file }
    }),
  )
}

export function sharedFileIds(files: readonly DraftFile[]): string[] {
  return files.flatMap((file) => ('artifactId' in file ? [file.artifactId] : []))
}
