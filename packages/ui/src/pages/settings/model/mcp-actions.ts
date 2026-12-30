import { answerWithin, LONG_ANSWER_MS } from '#shared/api/answer-within.js'
import { toast } from '#shared/ui/toast/index.js'
import { updateMcpServer } from '../api/settings.remote.js'
import { toastMcpFailure } from './feedback.js'
import { mcpCatalogReads, mcpDetailReads } from './settings-reads.js'
import type { McpServer } from '#shared/lib/mcp.js'

export async function refreshServer(serverId: string): Promise<void> {
  await Promise.all([mcpCatalogReads.refresh(), mcpDetailReads.refresh(serverId)])
}

export async function toggleServer(
  server: McpServer,
  changed: () => Promise<void> | void,
): Promise<void> {
  const { serverId, name } = server
  try {
    const updated = await answerWithin(
      updateMcpServer({
        serverId,
        expectedRevision: server.revision,
        enabled: !server.enabled,
      }),
      LONG_ANSWER_MS,
    )
    await refreshServer(serverId)
    await changed()
    toast(`「${updated.name}」を${updated.enabled ? '有効にしました' : '無効にしました'}`, {
      variant: 'success',
    })
  } catch (error) {
    toastMcpFailure(
      {
        refused: `「${name}」を${server.enabled ? '無効' : '有効'}にできませんでした`,
        unknown: `「${name}」を更新できたか分かりません`,
      },
      error,
    )
    await Promise.allSettled([refreshServer(serverId), changed()])
  }
}

export function toastAttached(): void {
  toast('認証情報をチャット依頼に紐付けました', { variant: 'success' })
}

export const ATTACH_FAILURE = {
  refused: '既存の認証情報を紐付けられませんでした',
  unknown: '既存の認証情報を紐付けられたか分かりません',
}
