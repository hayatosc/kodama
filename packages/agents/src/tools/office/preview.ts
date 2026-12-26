import type { OfficePreview, OfficePreviewSection } from '../../contracts.ts'
import type { ReadOffice } from './read.ts'

const PREVIEW_BYTES = 512 * 1024
const PREVIEW_ROWS = 200
const PREVIEW_COLUMNS = 50

/** What a file looks like in the preview, or null when it is not an Office file that can be read. */
export async function previewOffice(
  bytes: Uint8Array,
  read: ReadOffice,
): Promise<OfficePreview | null> {
  const { text, kind, complete } = await read(bytes, PREVIEW_BYTES).catch((error: unknown) => {
    if (error instanceof Error && error.message === 'unreadable') return { ...UNREAD }
    throw error
  })
  if (!kind) return null
  if (kind === 'workbook') {
    const sheets = split(text, /^\[Sheet ("(?:[^"\\]|\\.)*")(, hidden)?; each line .*\]$/)
    const sections = sheets.map(({ head: [, name = '""', hidden], lines }) => {
      const rows = lines.map((line) => line.split('\t').slice(1))
      const shown = rows.slice(0, PREVIEW_ROWS).map((row) => row.slice(0, PREVIEW_COLUMNS))
      const cut = rows.length > PREVIEW_ROWS || rows.some((row) => row.length > PREVIEW_COLUMNS)
      return {
        section: { title: String(JSON.parse(name)), hidden: Boolean(hidden), rows: shown },
        cut,
      }
    })
    return {
      kind,
      complete: complete && !sections.some(({ cut }) => cut),
      sections: sections.map(({ section }) => section),
    }
  }
  if (kind === 'document') return { kind, complete, sections: [{ blocks: blocksOf(text) }] }
  return {
    kind,
    complete,
    sections: split(text, /^\[Slide (\d+)(, hidden)?\]$/).map(
      ({ head: [, title = '', hidden], lines }): OfficePreviewSection => {
        const notesAt = lines.indexOf('[Notes]')
        const [shown, notes] =
          notesAt < 0
            ? [lines, []]
            : [
                lines.slice(0, notesAt),
                lines.slice(notesAt + 1).filter((line) => line.trim() !== title),
              ]
        return {
          title,
          hidden: Boolean(hidden),
          blocks: blocksOf(shown.join('\n')),
          ...(notes.length > 0 && { notes: notes.join('\n') }),
        }
      },
    ),
  }
}

const UNREAD = { text: '', kind: undefined, complete: true }

function split(text: string, heading: RegExp) {
  const parts: { head: RegExpExecArray; lines: string[] }[] = []
  for (const line of text.split('\n')) {
    const head = heading.exec(line)
    if (head) parts.push({ head, lines: [] })
    else if (line) parts.at(-1)?.lines.push(line)
  }
  return parts
}

/** Tables arrive as consecutive tab-separated lines; a single such line is ordinary text. */
function blocksOf(text: string): (string | string[][])[] {
  const blocks: (string | string[][])[] = []
  let table: string[][] = []
  const plain: string[] = []
  const endText = () => {
    const joined = plain.splice(0).join('\n').trim()
    if (joined) blocks.push(joined)
  }
  const endTable = () => {
    if (table.length > 1) {
      endText()
      blocks.push(table)
    } else plain.push(...table.map((cells) => cells.join('\t')))
    table = []
  }
  for (const line of text.split('\n')) {
    if (line.includes('\t')) table.push(line.split('\t'))
    else {
      endTable()
      plain.push(line)
    }
  }
  endTable()
  endText()
  return blocks
}
