import { fitPhoto, type DraftFile } from '#features/compose-message/index.js'
import { uploadWorkspaceFile } from '../api/upload.js'
import { downloadWorkspaceFile } from '../api/workspace.remote.js'
import type { UploadOptions } from '#shared/api/upload.js'
import type { WorkspaceMessageView } from '@kodama/agents/protocol'

type SharedFile = Extract<DraftFile, { artifactId: string }>
type Sharing = { workspaceId: string; requestId: string; file: File; shared?: SharedFile }

const sharings = new WeakMap<File, Sharing>()

async function sharingOf(workspaceId: string, file: File): Promise<Sharing> {
  const known = sharings.get(file)
  if (known?.workspaceId === workspaceId) return known
  const sharing = { workspaceId, requestId: crypto.randomUUID(), file: await fitPhoto(file) }
  sharings.set(file, sharing)
  return sharing
}

/** Shares each new file with the room and returns the list with every file uploaded. */
export async function shareRoomFiles(
  workspaceId: string,
  files: readonly DraftFile[],
  { signal, onprogress }: UploadOptions = {},
): Promise<SharedFile[]> {
  const sent = files.map(() => 0)
  return Promise.all(
    files.map(async (item, index) => {
      const report = (share: number) => {
        sent[index] = share
        onprogress?.(sent.reduce((total, each) => total + each, 0) / files.length)
      }
      if ('missing' in item) throw new Error('workspace_file_unavailable')
      if ('artifactId' in item) {
        report(1)
        return item
      }
      const sharing = await sharingOf(workspaceId, item.file)
      if (sharing.shared === undefined) {
        const { fileId } = await uploadWorkspaceFile(sharing, {
          ...(signal && { signal }),
          onprogress: report,
        })
        const { name, size } = sharing.file
        sharing.shared = { artifactId: fileId, filename: name, size }
      }
      report(1)
      return sharing.shared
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
