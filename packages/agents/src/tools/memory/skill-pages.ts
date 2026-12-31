import { boundOutput, utf8ByteLength } from '@earendil-works/chord/output'
import { int, opt, str } from '@earendil-works/pi-schema'
import { TOOL_OUTPUT_BYTES, TOOL_OUTPUT_LINES, toolPage } from '../../lib/tool-output.ts'
import { SKILL_LIST_LIMIT, type VisibleSkill } from '../../memory/skills.ts'

export const skillCursor = opt(str({ pattern: '^[a-z0-9-]{1,64}$' }))
export const skillOffset = opt(
  int({ minimum: 0, description: 'Continuation offset from the previous read.' }),
)

export function skillPage<T extends VisibleSkill>(rows: T[]) {
  const longest = rows.reduce((name, row) => (row.name.length > name.length ? row.name : name), '')
  const skills = toolPage(rows.slice(0, SKILL_LIST_LIMIT), { skills: [], nextCursor: longest })
  return { skills, nextCursor: skills.length < rows.length ? skills.at(-1)?.name : undefined }
}

export function skillText(text: string, offset = 0, prefix = ''): string {
  if (offset > text.length || (text.codePointAt(offset - 1) ?? 0) > 0xffff)
    throw new TypeError('Invalid skill offset')
  const footer = (next: number) => `\n\n[Continue with offset=${next}]`
  // Reserve space for both notices without counting them in the body offset.
  const reserve = prefix + footer(text.length)
  const page = boundOutput(text.slice(offset), {
    maxBytes: TOOL_OUTPUT_BYTES - utf8ByteLength(reserve),
    maxLines: TOOL_OUTPUT_LINES - reserve.split('\n').length,
    retain: 'head',
  })
  return prefix + page.text + (page.droppedBytes ? footer(offset + page.text.length) : '')
}
