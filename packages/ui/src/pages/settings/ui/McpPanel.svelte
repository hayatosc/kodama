<script lang="ts">
  import Plus from '@lucide/svelte/icons/plus'
  import { findMcpPreset, MCP_PRESETS, type McpServer } from '#shared/lib/mcp.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import { addMcpServer, mcpCatalog, updateMcpServer } from '../api/settings.remote.js'
  import { toastMcpFailure } from '../model/feedback.js'
  import { mcpCatalogReads, mcpDetailReads } from '../model/settings-reads.js'
  import McpConnectDialog from './McpConnectDialog.svelte'
  import McpConnectionStatus from './McpConnectionStatus.svelte'
  import McpServerIcon from './McpServerIcon.svelte'
  import ReadFailed from './ReadFailed.svelte'
  import ServiceCard from './ServiceCard.svelte'
  import type { ListNavigation } from '../model/list-navigation.svelte.js'

  let {
    lists,
    onopen,
    onchanged,
  }: {
    lists: ListNavigation
    onopen: (serverId: string) => void
    onchanged: () => Promise<void> | void
  } = $props()

  const catalog = mcpCatalog()

  let togglingId: string | undefined = $state()
  let registeringId: string | undefined = $state()
  let connectOpen = $state(false)
  let connectTarget: McpServer | undefined = $state()

  function openNewConnect(): void {
    connectTarget = undefined
    connectOpen = true
  }

  function openServerConnect(server: McpServer): void {
    connectTarget = server
    connectOpen = true
  }

  async function registerConnector(preset: (typeof MCP_PRESETS)[number]): Promise<void> {
    if (registeringId) return
    registeringId = preset.id
    try {
      const server = await addMcpServer({ name: preset.name, endpoint: preset.endpoint })
      await mcpCatalogReads.refresh()
      if (!connectOpen) openServerConnect(server)
    } catch (error) {
      toastMcpFailure(
        {
          refused: `「${preset.name}」を登録できませんでした`,
          unknown: `「${preset.name}」を登録できたか分かりません`,
        },
        error,
      )
    } finally {
      registeringId = undefined
    }
  }

  async function toggleEnabled(server: McpServer): Promise<void> {
    if (togglingId) return
    togglingId = server.serverId
    try {
      const updated = await updateMcpServer({
        serverId: server.serverId,
        expectedRevision: server.revision,
        enabled: !server.enabled,
      })
      await Promise.all([mcpCatalogReads.refresh(), mcpDetailReads.refresh(server.serverId)])
      await onchanged()
      toast(`「${updated.name}」を${updated.enabled ? '有効にしました' : '無効にしました'}`, {
        variant: 'success',
        duration: 4000,
      })
    } catch (error) {
      toastMcpFailure(
        {
          refused: `「${server.name}」を${server.enabled ? '無効' : '有効'}にできませんでした`,
          unknown: `「${server.name}」を更新できたか分かりません`,
        },
        error,
      )
      await Promise.allSettled([
        mcpCatalogReads.refresh(),
        mcpDetailReads.refresh(server.serverId),
        onchanged(),
      ])
    } finally {
      togglingId = undefined
    }
  }

  async function handleConnected(serverId: string): Promise<void> {
    await Promise.all([mcpCatalogReads.refresh(), mcpDetailReads.refresh(serverId)])
    await onchanged()
  }
</script>

<div class="flex flex-col gap-6">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h2 class="type-lg font-semibold">MCP サーバー</h2>
      <p class="text-sm text-muted-foreground">
        接続したツールは稼働中の全エージェントへ自動同期されます。
      </p>
    </div>
    <Button type="button" onclick={openNewConnect}>
      <Plus class="size-4" aria-hidden="true" />
      MCP サーバーを接続
    </Button>
  </div>

  {#if catalog.current?.clientMetadata === null}
    <Callout.Root variant="destructive">
      <Callout.Title>Web UI からの OAuth 接続は利用できません</Callout.Title>
      <Callout.Description>
        この環境では接続先の公開 HTTPS URL が設定されていないため、新しい OAuth
        接続を開始できません。固定の Bearer
        トークンは、接続ダイアログの「高度な認証設定」から登録できます。
      </Callout.Description>
    </Callout.Root>
  {/if}

  {#if catalog.error}
    <ReadFailed
      title="MCP サーバー一覧を読み込めませんでした"
      error={catalog.error}
      onretry={() => mcpCatalogReads.refresh()}
    />
  {:else if catalog.current}
    {const servers = $derived(catalog.current.servers)}
    {const summaries = $derived(catalog.current.summaries)}
    {#if servers.length}
      <section class="flex flex-col gap-2">
        <h3 class="text-sm font-semibold">登録済みのサーバー</h3>
        <Table.Records
          label="登録済みの MCP サーバー"
          columns={[
            'サーバー',
            { label: '接続', class: 'w-[21%]' },
            { label: 'ツール', class: 'w-[17%]' },
            { label: '操作', class: 'w-[32%] text-end' },
          ]}
        >
          {#each servers as server (server.serverId)}
            {const summary = $derived(summaries[server.serverId])}
            <Table.Record>
              <Table.RecordCell kind="full">
                <button
                  type="button"
                  class="flex min-h-10 max-w-full items-center gap-3 rounded-md text-start"
                  {@attach lists.item(server.serverId)}
                  aria-describedby={`endpoint-${server.serverId}`}
                  onclick={() => onopen(server.serverId)}
                >
                  <McpServerIcon
                    name={server.name}
                    endpoint={server.endpoint}
                    iconDataUrl={server.iconDataUrl}
                    decorative
                  />
                  <span
                    class="min-w-0 font-semibold wrap-anywhere underline-offset-4 hover:underline"
                  >
                    {server.name}
                  </span>
                </button>
                <div
                  id={`endpoint-${server.serverId}`}
                  class="mono-xs truncate text-muted-foreground"
                >
                  {server.endpoint}
                </div>
              </Table.RecordCell>
              <Table.RecordCell label="接続">
                <div class="flex flex-wrap items-center gap-1.5">
                  <McpConnectionStatus status={summary?.authStatus} enabled={server.enabled} />
                </div>
              </Table.RecordCell>
              <Table.RecordCell label="ツール">
                {#if server.inspectionError}
                  <Badge variant="destructive">確認に失敗</Badge>
                {:else if !summary || summary.authStatus === 'unknown'}
                  <span class="text-xs text-muted-foreground">取得できませんでした</span>
                {:else if server.inspectedAt === null}
                  <span class="text-xs text-muted-foreground">未取得</span>
                {:else}
                  <span class="text-xs">
                    {summary?.activeToolCount ?? 0} / {summary?.totalToolCount ?? 0} 件有効
                  </span>
                {/if}
              </Table.RecordCell>
              <Table.RecordCell kind="actions">
                <div class="flex flex-wrap justify-end gap-1.5 @max-2xl:justify-start">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onclick={() => onopen(server.serverId)}
                  >
                    編集
                  </Button>
                  {#if
                    summary?.authStatus === 'needs_reauth' || summary?.authStatus === 'unconnected'
                  }
                    <Button
                      type="button"
                      size="sm"
                      variant={summary?.authStatus === 'needs_reauth' ? 'primary' : 'secondary'}
                      onclick={() => openServerConnect(server)}
                    >
                      {summary?.authStatus === 'needs_reauth' ? '再接続' : '接続'}
                    </Button>
                  {/if}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={!!togglingId}
                    onclick={() => void toggleEnabled(server)}
                  >
                    {server.enabled ? '無効にする' : '有効にする'}
                  </Button>
                </div>
              </Table.RecordCell>
            </Table.Record>
          {/each}
        </Table.Records>
      </section>
    {/if}
    <section aria-label="コネクター" class="@container flex flex-col gap-2">
      <h3 class="text-sm font-semibold">コネクター</h3>
      <ul class="grid gap-2 @2xl:grid-cols-2">
        {#each MCP_PRESETS as preset (preset.id)}
          {const server = $derived(
            servers.find((item) => findMcpPreset(item.endpoint)?.id === preset.id),
          )}
          {const status = $derived(server && summaries[server.serverId]?.authStatus)}
          <li aria-label={preset.name} class="min-w-0">
            <ServiceCard name={preset.name} provider={preset.icon}>
              <p class="text-xs text-muted-foreground">{preset.description}</p>
              {#snippet actions()}
                {#if server}<McpConnectionStatus {status} enabled={server.enabled} />{/if}
                {#if server && (!status || status === 'unknown')}
                  <Button size="sm" variant="secondary" onclick={() => onopen(server.serverId)}>
                    詳細を確認
                  </Button>
                {:else if status !== 'connected'}
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-label={`${preset.name} に${status === 'needs_reauth' ? '再接続' : '接続'}`}
                    disabled={!!registeringId}
                    onclick={() =>
                      server ? openServerConnect(server) : void registerConnector(preset)
                    }
                  >
                    {registeringId === preset.id
                      ? '登録中…'
                      : status === 'needs_reauth'
                        ? '再接続'
                        : '接続'}
                  </Button>
                {/if}
              {/snippet}
            </ServiceCard>
          </li>
        {/each}
      </ul>
    </section>
  {:else}
    <p class="text-sm text-muted-foreground">MCP サーバー一覧を読み込んでいます…</p>
  {/if}
</div>

<McpConnectDialog
  bind:open={connectOpen}
  server={connectTarget}
  clientMetadata={catalog.current?.clientMetadata ?? null}
  onconnected={handleConnected}
/>
