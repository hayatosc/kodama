<script lang="ts">
  import Plug from '@lucide/svelte/icons/plug'
  import Plus from '@lucide/svelte/icons/plus'
  import { findMcpPreset, MCP_PRESETS, type McpServer } from '#shared/lib/mcp.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Empty from '#shared/ui/empty/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import McpServerIcon from '../../../entities/mcp/ui/McpServerIcon.svelte'
  import { addMcpServer, mcpCatalog, updateMcpServer } from '../api/settings.remote.js'
  import ProviderIcon from '../credentials/ProviderIcon.svelte'
  import { toastMcpFailure } from '../model/feedback.js'
  import { mcpCatalogReads, mcpDetailReads } from '../model/settings-reads.js'
  import ReadFailed from '../ui/ReadFailed.svelte'
  import McpConnectDialog from './McpConnectDialog.svelte'

  let {
    onopen,
    onchanged,
  }: {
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
        トークンは、接続ダイアログの「高度な設定」から登録できます。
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
    <section aria-label="コネクター" class="@container flex flex-col gap-2">
      <h3 class="text-sm font-semibold">コネクター</h3>
      <ul class="grid gap-2 @3xl:grid-cols-2">
        {#each MCP_PRESETS as preset (preset.id)}
          {const server = $derived(
            servers.find((item) => findMcpPreset(item.endpoint)?.id === preset.id),
          )}
          {const status = $derived(server && summaries[server.serverId]?.authStatus)}
          <li
            aria-label={preset.name}
            class="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-lg border p-3 @max-2xs:grid-cols-[auto_1fr]"
          >
            <ProviderIcon provider={preset.icon} class="bg-muted" />
            <div class="flex flex-col gap-0.5">
              <span class="text-sm font-semibold">{preset.name}</span>
              <p class="text-xs text-muted-foreground">{preset.description}</p>
            </div>
            <div
              class="flex flex-col items-end gap-1.5 @max-2xs:col-start-2 @max-2xs:flex-row @max-2xs:items-center"
            >
              {#if status === 'connected'}
                <Badge variant="live">接続済み</Badge>
              {:else}
                {#if status === 'needs_reauth'}
                  <Badge variant="destructive">要再認証</Badge>
                {:else if server}
                  <Badge variant="neutral">未接続</Badge>
                {/if}
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  aria-label={`${preset.name} に${status === 'needs_reauth' ? '再接続' : '接続'}`}
                  disabled={catalog.current.clientMetadata === null || !!registeringId}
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
            </div>
          </li>
        {/each}
      </ul>
    </section>

    {#if servers.length === 0}
      <Empty.Root>
        <Empty.Media>
          <Plug class="size-6 text-muted-foreground" aria-hidden="true" />
        </Empty.Media>
        <Empty.Title>MCP サーバーがありません</Empty.Title>
        <Empty.Description>
          「MCP サーバーを接続」から公開 HTTPS エンドポイントを登録してください。
        </Empty.Description>
        <Empty.Content>
          <Button type="button" aria-label="最初の MCP サーバーを接続" onclick={openNewConnect}>
            MCP サーバーを接続
          </Button>
        </Empty.Content>
      </Empty.Root>
    {:else}
      <Table.Root label="登録済みの MCP サーバー" class="@max-sm:block">
        <Table.Header class="@max-sm:hidden">
          <Table.Row>
            <Table.Head>サーバー</Table.Head>
            <Table.Head>接続</Table.Head>
            <Table.Head>ツール</Table.Head>
            <Table.Head class="text-end">操作</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body class="@max-sm:flex @max-sm:flex-col @max-sm:gap-3">
          {#each servers as server (server.serverId)}
            {const summary = $derived(summaries[server.serverId])}
            <Table.Row class="@max-sm:block @max-sm:rounded-xl @max-sm:border @max-sm:p-4">
              <Table.Cell class="@max-sm:block @max-sm:border-0 @max-sm:p-0">
                <div class="flex min-w-0 items-center gap-3">
                  <McpServerIcon
                    name={server.name}
                    endpoint={server.endpoint}
                    iconDataUrl={server.iconDataUrl}
                    decorative
                  />
                  <div class="flex min-w-0 flex-col gap-0.5">
                    <button
                      type="button"
                      class="w-fit text-start font-semibold underline-offset-4 hover:underline"
                      onclick={() => onopen(server.serverId)}
                    >
                      {server.name}
                    </button>
                    <span class="mono-xs truncate text-muted-foreground">{server.endpoint}</span>
                  </div>
                </div>
              </Table.Cell>
              <Table.Cell class="@max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:pt-2">
                <span class="hidden text-xs text-muted-foreground @max-sm:block">接続</span>
                <div class="flex flex-wrap items-center gap-1.5">
                  {#if summary?.authStatus === 'connected'}
                    <Badge variant="live">接続済み</Badge>
                  {:else if summary?.authStatus === 'needs_reauth'}
                    <Badge variant="destructive">要再認証</Badge>
                  {:else}
                    <Badge variant="neutral">未接続</Badge>
                  {/if}
                  <Badge variant={server.enabled ? 'live' : 'neutral'}>
                    {server.enabled ? '有効' : '無効'}
                  </Badge>
                </div>
              </Table.Cell>
              <Table.Cell class="@max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:pt-1">
                <span class="hidden text-xs text-muted-foreground @max-sm:block">ツール</span>
                {#if server.inspectionError}
                  <Badge variant="destructive">検閲エラー</Badge>
                {:else if server.inspectedAt === null}
                  <span class="text-xs text-muted-foreground">未取得</span>
                {:else}
                  <span class="text-xs">
                    {summary?.activeToolCount ?? 0} / {summary?.totalToolCount ?? 0} 件有効
                  </span>
                {/if}
              </Table.Cell>
              <Table.Cell
                class="text-end @max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:pt-3 @max-sm:text-start"
              >
                <div class="flex flex-wrap justify-end gap-1.5 @max-sm:justify-start">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onclick={() => onopen(server.serverId)}
                  >
                    編集
                  </Button>
                  {#if summary?.authStatus !== 'connected'}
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
                    disabled={togglingId === server.serverId}
                    onclick={() => void toggleEnabled(server)}
                  >
                    {server.enabled ? '無効にする' : '有効にする'}
                  </Button>
                </div>
              </Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    {/if}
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
