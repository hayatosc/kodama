/**
 * Where the settings dialog is, kept in the URL fragment (`#settings/<section>`) so a reload or a
 * link opens it at the same place, and leaving the fragment closes it. The workspace opens it and
 * the dialog moves within it, so both read the same fragment.
 *
 * @module
 */

import { validate } from 'uuid'

/** The dialog's sections, in the order its navigation lists them. */
export const SECTIONS = ['agents', 'credentials', 'usage', 'audit', 'consistency'] as const

/** One section of the dialog. */
export type Section = (typeof SECTIONS)[number]

/**
 * The open dialog's place: no section shows the navigation alone on a phone and the first section
 * beside it on wider screens; `agentId` opens one agent.
 */
export type SettingsRoute =
  | { section?: undefined }
  | { section: Exclude<Section, 'agents'> }
  | { section: 'agents'; agentId?: string }

const PREFIX = '#settings'

function isSection(value: string): value is Section {
  return SECTIONS.some((section) => section === value)
}

/** The place `hash` names, or `undefined` when it does not open the dialog. */
export function parseSettingsHash(hash: string): SettingsRoute | undefined {
  if (hash !== PREFIX && !hash.startsWith(`${PREFIX}/`)) return undefined
  const [section = '', detail, ...rest] = hash.slice(PREFIX.length + 1).split('/')
  // Bare `#settings` (empty section) intentionally opens the dialog with no section
  // selected; an unknown or malformed section falls back to the first section instead
  // of a section-less dialog a phone user cannot navigate from.
  if (section === '') return rest.length > 0 ? { section: 'agents' } : {}
  if (!isSection(section) || rest.length > 0) return { section: 'agents' }
  if (section !== 'agents') return detail === undefined ? { section } : { section: 'agents' }
  if (detail === undefined) return { section }
  return validate(detail) ? { section, agentId: detail.toLowerCase() } : { section }
}

/** The fragment that opens the dialog at `route`. */
export function settingsHash(route: SettingsRoute): `#settings${string}` {
  if (route.section === undefined) return PREFIX
  if (route.section !== 'agents') return `${PREFIX}/${route.section}`
  return route.agentId === undefined ? `${PREFIX}/agents` : `${PREFIX}/agents/${route.agentId}`
}
