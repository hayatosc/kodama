import type { Section } from '#shared/config/settings-route.js'

export const SECTION_WORDS: Record<Section, string> = {
  agents: 'エージェント',
  credentials: '認証情報',
  mcp: 'MCP',
  usage: '使用量',
  audit: '変更履歴',
  consistency: '点検',
}
