import type { Section } from '#shared/config/settings-route.js'

export const SECTION_WORDS: Record<Section, string> = {
  agents: 'エージェント',
  credentials: '認証情報',
  usage: '使用量',
  audit: '監査',
  consistency: '整合性',
}
