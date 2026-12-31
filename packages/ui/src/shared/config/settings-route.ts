import { validate } from 'uuid'

export const SECTIONS = ['agents', 'credentials', 'mcp', 'usage', 'audit', 'consistency'] as const

export type Section = (typeof SECTIONS)[number]

export type SettingsRoute =
  | { section?: undefined }
  | { section: Exclude<Section, 'agents' | 'credentials' | 'mcp'> }
  | { section: 'agents'; agentId?: string }
  | { section: 'credentials'; provider?: string }
  | { section: 'mcp'; serverId?: string }

const PREFIX = '#settings'
const PROVIDER_ID = /^[a-z][a-z0-9-]{0,63}$/u

function isSection(value: string): value is Section {
  return SECTIONS.some((section) => section === value)
}

/** The part after `?` in a settings address: how its list is narrowed. */
export function settingsFilters(hash: string): URLSearchParams {
  const [, filters = ''] = hash.split('?')
  return new URLSearchParams(filters)
}

export function parseSettingsHash(address: string): SettingsRoute | undefined {
  const [hash = ''] = address.split('?')
  if (hash !== PREFIX && !hash.startsWith(`${PREFIX}/`)) return undefined
  const [section = '', detail, ...rest] = hash.slice(PREFIX.length + 1).split('/')
  if (section === '') return rest.length > 0 ? { section: 'agents' } : {}
  if (!isSection(section) || rest.length > 0) return { section: 'agents' }
  if (section === 'agents') {
    if (detail === undefined) return { section }
    return validate(detail) ? { section, agentId: detail.toLowerCase() } : { section }
  }
  if (section === 'credentials') {
    if (detail === undefined) return { section }
    const normalized = detail.toLowerCase()
    return PROVIDER_ID.test(normalized) ? { section, provider: normalized } : { section }
  }
  if (section === 'mcp') {
    if (detail === undefined) return { section }
    return validate(detail) ? { section, serverId: detail.toLowerCase() } : { section }
  }
  return detail === undefined ? { section } : { section: 'agents' }
}

export function settingsHash(route: SettingsRoute): `#settings${string}` {
  if (route.section === undefined) return PREFIX
  if (route.section === 'agents') {
    return route.agentId === undefined ? `${PREFIX}/agents` : `${PREFIX}/agents/${route.agentId}`
  }
  if (route.section === 'credentials') {
    return route.provider === undefined
      ? `${PREFIX}/credentials`
      : `${PREFIX}/credentials/${route.provider}`
  }
  if (route.section === 'mcp') {
    return route.serverId === undefined ? `${PREFIX}/mcp` : `${PREFIX}/mcp/${route.serverId}`
  }
  return `${PREFIX}/${route.section}`
}
