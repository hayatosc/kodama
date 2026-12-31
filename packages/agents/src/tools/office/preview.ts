import * as v from 'valibot'
import type { OfficePreview, OfficePreviewBlock, OfficePreviewSection } from '../../contracts.ts'
import type { ReadOffice } from './read.ts'

const PREVIEW_BYTES = 512 * 1024
const PREVIEW_ROWS = 200
const PREVIEW_COLUMNS = 50
const PREVIEW_CELLS = 20_000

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
  const table = tableLimit()
  const sections = sectionsOf(kind, text, table.cut)
  return { kind, complete: complete && !table.wasCut(), sections }
}

type Cut = (rows: string[][]) => string[][]

function sectionsOf(kind: OfficePreview['kind'], text: string, cut: Cut): OfficePreviewSection[] {
  if (kind === 'document') return [documentSection(text, cut)]
  if (kind === 'workbook')
    return split(
      text,
      /^\[Sheet ("(?:[^"\\]|\\.)*")(, hidden)?(?:, charts: (.+?))?(?:, \d+ comments below the rows)?; each line .*\]$/,
    ).map(({ head: [, name = '""', hidden, charts], lines }) => {
      const [filled, comments] = withoutComments(lines)
      const cells = filled.map((line) => line.split('\t'))
      const rows = cut(cells.map((row) => row.slice(1)))
      return {
        title: String(JSON.parse(name)),
        hidden: Boolean(hidden),
        ...(charts && { charts: v.parse(v.array(v.string()), JSON.parse(`[${charts}]`)) }),
        rows,
        rowNumbers: cells.slice(0, rows.length).map(([number]) => Number(number)),
        ...comments,
      }
    })
  return split(text, /^\[Slide (\d+)(, hidden)?\]$/).map(
    ({ head: [, title = '', hidden], lines: all }) => {
      const [lines, comments] = withoutComments(all)
      const notesAt = lines.indexOf('[Notes]')
      const shown = notesAt < 0 ? lines : lines.slice(0, notesAt)
      const notes =
        notesAt < 0 ? [] : lines.slice(notesAt + 1).filter((line) => line.trim() !== title)
      return {
        title,
        hidden: Boolean(hidden),
        blocks: blocksOf(shown.join('\n'), cut),
        ...(notes.length > 0 && { notes: notes.join('\n') }),
        ...comments,
      }
    },
  )
}

function commentsOf(lines: string[]) {
  return lines.flatMap((line) => {
    const found = /^(.*?)(?: on "(.*?)")?( \(resolved\))?: (.*)$/.exec(line)
    if (!found) return []
    const [, author = '', on, resolved, text = ''] = found
    return [{ author, ...(on && { on }), text, resolved: Boolean(resolved) }]
  })
}

function withoutComments(lines: string[]): [string[], Pick<OfficePreviewSection, 'comments'>] {
  const at = lines.lastIndexOf('[Comments]')
  return at < 0 ? [lines, {}] : [lines.slice(0, at), { comments: commentsOf(lines.slice(at + 1)) }]
}

function documentSection(text: string, cut: Cut): OfficePreviewSection {
  const [body = '', ...rest] = text.split(/\n(?=\[(?:Footnotes|Comments|Tracked changes)\]\n)/)
  const section: OfficePreviewSection = { blocks: blocksOf(body, cut) }
  for (const part of rest) {
    const [title, ...lines] = part.trimEnd().split('\n')
    if (title === '[Footnotes]') section.footnotes = lines.join('\n')
    else if (title === '[Comments]') section.comments = commentsOf(lines)
    else
      section.changes = lines.flatMap((line) => {
        const found = /^(.*?) (inserted|deleted) "(.*)"$/.exec(line)
        if (!found) return []
        const [, author = '', kind, changed = ''] = found
        return [{ author, kind: kind === 'inserted' ? 'inserted' : 'deleted', text: changed }]
      })
  }
  return section
}

/** Rows are drawn as wide as the widest one, so the shared budget counts cells drawn, not cells filled. */
function tableLimit() {
  let cellsLeft = PREVIEW_CELLS
  let wasCut = false
  const cut: Cut = (rows) => {
    const width = Math.min(
      PREVIEW_COLUMNS,
      rows.reduce((widest, row) => Math.max(widest, row.length), 1),
    )
    const shown = rows
      .slice(0, Math.min(PREVIEW_ROWS, Math.floor(cellsLeft / width)))
      .map((row) => row.slice(0, width))
    cellsLeft -= shown.length * width
    wasCut ||= shown.length < rows.length || rows.some((row) => row.length > width)
    return shown
  }
  return { cut, wasCut: () => wasCut }
}

const UNREAD = { text: '', kind: undefined, complete: true }

/** XML cannot hold this character, so it never comes from the text of a file. */
const MARK = '\uFFFE'
const MARKED = /^\uFFFE(\d*)\|(\d+)\|([^\uFFFE]*)\uFFFE(.*)$/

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
function blocksOf(text: string, cut: Cut): OfficePreviewBlock[] {
  const blocks: OfficePreviewBlock[] = []
  let table: string[][] = []
  const plain: string[] = []
  const endText = () => {
    const joined = plain.splice(0).join('\n').trim()
    if (joined) blocks.push(joined)
  }
  const endTable = () => {
    if (table.length > 1) {
      endText()
      const shown = cut(table)
      if (shown.length > 0) blocks.push(shown)
    } else plain.push(...table.map((cells) => cells.join('\t')))
    table = []
  }
  for (const line of text.split('\n')) {
    const marked = MARKED.exec(line)
    if (marked) {
      endTable()
      endText()
      const [, heading, depth, label = '', text = ''] = marked
      const shown = text.replaceAll('\t', ' ')
      blocks.push(
        heading
          ? { heading: Number(heading), text: `${label} ${shown}`.trim() }
          : { label, depth: Number(depth), text: shown },
      )
    } else if (line.startsWith(MARK)) continue
    else if (line.includes('\t')) table.push(line.split('\t'))
    else {
      endTable()
      plain.push(line.replace(/^\[Chart\] ?/, ''))
    }
  }
  endTable()
  endText()
  return blocks
}
