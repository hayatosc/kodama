import {
  AttachmentFilename,
  MAX_ARTIFACT_BYTES,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  type AttachmentRef,
} from '@kodama/agents/events'
import * as v from 'valibot'
import { isPhoto, PHOTO_BYTES, unreadablePhotos } from './photo.js'

export type DraftFile =
  | AttachmentRef
  | { filename: string; size: number; file: File }
  | { filename: string; size: number; missing: true }

const inMb = (bytes: number) => `${bytes / 1024 / 1024} MB`

/** What a file will weigh once sent: photos are made smaller on the way. */
function sentSize(item: DraftFile): number {
  return 'file' in item && isPhoto(item.file) ? Math.min(item.size, PHOTO_BYTES) : item.size
}

export function attachmentError(files: DraftFile[]): string | undefined {
  if (files.length > MAX_ATTACHMENTS)
    return `一度に添付できるファイルは${MAX_ATTACHMENTS}件までです。`
  const large = files.find((file) => sentSize(file) > MAX_ARTIFACT_BYTES)
  if (large)
    return `「${large.filename}」は${inMb(MAX_ARTIFACT_BYTES)}を超えているため添付できません。`
  if (files.reduce((total, file) => total + sentSize(file), 0) > MAX_ATTACHMENT_BYTES)
    return `添付ファイルの合計を${inMb(MAX_ATTACHMENT_BYTES)}以内にしてください。`
  for (const { filename } of files) {
    if (!v.is(AttachmentFilename, filename)) return 'ファイル名を変更してから添付してください。'
  }
  return undefined
}

/** Drops the photos no agent could look at from a draft, and says why. */
export async function checkPhotos(
  added: readonly File[],
  refuse: (files: ReadonlySet<File>, message: string) => void,
): Promise<void> {
  const [first, ...others] = await unreadablePhotos(added)
  if (first === undefined) return
  refuse(
    new Set([first, ...others]),
    `「${first.name}」${others.length > 0 ? `など${others.length + 1}件` : ''}は、このブラウザでは開けない形式（HEIC）の写真です。JPEGで保存し直してから添付してください。`,
  )
}

export function withoutFiles(drafts: readonly DraftFile[], files: ReadonlySet<File>): DraftFile[] {
  return drafts.filter((item) => !('file' in item && files.has(item.file)))
}

export function messageLabel(text: string, files: readonly DraftFile[] = []): string {
  return [text, ...files.map((file) => `📎 ${file.filename}`)].filter(Boolean).join('\n')
}
