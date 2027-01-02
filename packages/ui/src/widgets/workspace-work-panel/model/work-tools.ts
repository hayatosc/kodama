export const allowedTools = [
  ['current_time', '現在時刻'],
  ['create_artifact', '成果物の作成'],
  ['read_artifact', '成果物の参照'],
  ['list_artifacts', '成果物の一覧'],
  ['web_search', 'Web 検索'],
  ['web_fetch', 'Web ページの取得'],
  ['skill_read', 'スキルの参照'],
  ['list_skills', 'スキルの一覧'],
  ['memory_search', 'メモリの検索'],
  ['send_outbox', '確認の依頼'],
] as const

export function toolLabel(tool: string): string {
  return allowedTools.find(([name]) => name === tool)?.[1] ?? '操作'
}
