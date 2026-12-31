import { type ArtifactUpload, MAX_ARTIFACT_BYTES } from '../contracts.ts'
import type { FileReaders } from './artifacts.ts'
import { isZip } from './office/read.ts'
import { isPdf } from './pdf/read.ts'

const OFFICE = {
  docx: { kind: 'document', name: 'Word document', library: 'docx' },
  xlsx: { kind: 'workbook', name: 'Excel workbook', library: 'xlsx' },
  pptx: { kind: 'slides', name: 'PowerPoint file', library: 'pptxgenjs' },
} as const
const LEGACY: Record<string, string> = { doc: '.docx', xls: '.xlsx', ppt: '.pptx' }

const isOffice = (extension: string): extension is keyof typeof OFFICE => extension in OFFICE

/** Refuse a file made by the agent that the program its name promises could not open. */
export async function assertOpens(
  { filename, bytes }: Pick<ArtifactUpload, 'filename' | 'bytes'>,
  office: FileReaders['office'],
  signal?: AbortSignal,
): Promise<void> {
  const extension = /\.([a-z]+)$/i.exec(filename)?.[1]?.toLowerCase() ?? ''
  const refuse = (reason: string) => {
    throw new TypeError(
      `file_does_not_open: ${JSON.stringify(filename)} ${reason} Nothing was saved. Fix it and create the file again.`,
    )
  }
  if (extension === 'pdf' && !isPdf(bytes))
    refuse('is not a PDF. Create it with execute_code and its built-in pdf-document module.')
  const modern = LEGACY[extension]
  if (modern) refuse(`uses an outdated format. Create a ${modern} file instead.`)
  if (!isOffice(extension)) return
  const { kind, name, library } = OFFICE[extension]
  const guidance = `Create it with execute_code and the ${library} package, and return the bytes that package produces.`
  if (!isZip(bytes)) refuse(`is not a ${name}. ${guidance}`)
  let read
  try {
    read = await office(bytes, MAX_ARTIFACT_BYTES, signal)
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof Error && error.message === 'timeout') return
    refuse(`is damaged. ${guidance}`)
  }
  if (read?.kind !== kind) refuse(`is not a ${name}. ${guidance}`)
  const broken = /(?:^|\t)(NaN|-?Infinity|undefined|\[object Object\])(?:\t|$)/m.exec(
    read?.text ?? '',
  )?.[1]
  if (kind === 'workbook' && broken)
    refuse(
      `has a cell with ${broken}, which spreadsheet programs report as damage. Check how the values are calculated.`,
    )
  if (!read?.text.replaceAll(/^\[.*\]$/gm, '').trim())
    refuse(
      `opens without any text. ${library === 'docx' ? 'Text in a Paragraph must be a string or a TextRun, not a plain object. ' : ''}${guidance}`,
    )
}
