import { validate } from 'uuid'

export const SECTIONS = ['agents', 'credentials', 'usage', 'audit', 'consistency'] as const

export type Section = (typeof SECTIONS)[number]

export type SettingsRoute =
  | { section?: undefined }
  | { section: Exclude<Section, 'agents'> }
  | { section: 'agents'; agentId?: string }

const PREFIX = '#settings'

function isSection(value: string): value is Section {
  return SECTIONS.some((section) => section === value)
}

export function parseSettingsHash(hash: string): SettingsRoute | undefined {
  if (hash !== PREFIX && !hash.startsWith(`${PREFIX}/`)) return undefined
  const [section = '', detail, ...rest] = hash.slice(PREFIX.length + 1).split('/')
  if (section === '') return rest.length > 0 ? { section: 'agents' } : {}
  if (!isSection(section) || rest.length > 0) return { section: 'agents' }
  if (section !== 'agents') return detail === undefined ? { section } : { section: 'agents' }
  if (detail === undefined) return { section }
  return validate(detail) ? { section, agentId: detail.toLowerCase() } : { section }
}

export function settingsHash(route: SettingsRoute): `#settings${string}` {
  if (route.section === undefined) return PREFIX
  if (route.section !== 'agents') return `${PREFIX}/${route.section}`
  return route.agentId === undefined ? `${PREFIX}/agents` : `${PREFIX}/agents/${route.agentId}`
}
