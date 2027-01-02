export interface VisibleSkill {
  name: string
  description: string
}

const SKILL_NAME_PATTERN = /^[a-z0-9-]{1,64}$/
export const MAX_SKILL_DESCRIPTION = 1_024
export const MAX_SKILL_BODY = 50_000
export const SKILL_LIST_LIMIT = 50
export const SKILL_ARCHIVE_DAYS = 30

export function isSkillName(name: string): boolean {
  return SKILL_NAME_PATTERN.test(name)
}

export interface SkillWrite {
  agentId: string
  name: string
  description: string
  body: string
  evidence: string
  revision?: number
}

export function checkedSkill(write: SkillWrite): SkillWrite {
  if (!isSkillName(write.name)) throw new TypeError(`Invalid skill name: ${write.name}`)
  const description = write.description.trim()
  const body = write.body.trim()
  if (description.length === 0 || description.length > MAX_SKILL_DESCRIPTION) {
    throw new TypeError(`A skill description has 1–${MAX_SKILL_DESCRIPTION} characters`)
  }
  if (body.length === 0 || body.length > MAX_SKILL_BODY) {
    throw new TypeError(`A skill body has 1–${MAX_SKILL_BODY} characters`)
  }
  return { ...write, description, body }
}
