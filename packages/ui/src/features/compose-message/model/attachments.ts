import {
  AttachmentFilename,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  type AttachmentRef,
} from '@kodama/agents/events'
import * as v from 'valibot'

export type DraftFile =
  | AttachmentRef
  | { filename: string; size: number; file: File }
  | { filename: string; size: number; missing: true }

export function attachmentError(files: DraftFile[]): string | undefined {
  if (files.length > MAX_ATTACHMENTS)
    return `一度に添付できるファイルは${MAX_ATTACHMENTS}件までです。`
  if (files.reduce((total, file) => total + file.size, 0) > MAX_ATTACHMENT_BYTES)
    return `添付ファイルの合計を${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB以内にしてください。`
  for (const { filename } of files) {
    if (!v.is(AttachmentFilename, filename)) return 'ファイル名を変更してから添付してください。'
  }
  return undefined
}

export function messageLabel(text: string, files: readonly DraftFile[] = []): string {
  return [text, ...files.map((file) => `📎 ${file.filename}`)].filter(Boolean).join('\n')
}
