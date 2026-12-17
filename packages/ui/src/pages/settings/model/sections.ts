/**
 * The settings dialog's sections as the operator reads them.
 *
 * @module
 */

import type { Section } from '#shared/lib/settings-route.js'

/** The section names the navigation and headings show. */
export const SECTION_WORDS: Record<Section, string> = {
  agents: 'エージェント',
  credentials: '認証情報',
  mcp: 'MCP',
  usage: '使用量',
  audit: '監査',
  consistency: '整合性',
}
