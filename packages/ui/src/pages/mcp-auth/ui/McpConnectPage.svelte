<script lang="ts">
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { validate } from 'uuid'
  import { settingsHash } from '#shared/config/settings-route.js'
  import {
    MCP_CREDENTIAL_KIND_WORDS,
    MCP_DISCOVERY_OUTCOME_WORDS,
    type McpDiscoveryOutcome,
  } from '#shared/lib/mcp.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button, buttonVariants } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Card from '#shared/ui/card/index.js'
  import { Toaster, toast } from '#shared/ui/toast/index.js'
  import McpServerIcon from '../../../entities/mcp/ui/McpServerIcon.svelte'
  import {
    attachMcpCredential,
    mcpCatalog,
    mcpServerDetail,
  } from '../../../widgets/settings-sections/api/settings.remote.js'
  import McpConnectDialog from '../../../widgets/settings-sections/mcp/McpConnectDialog.svelte'
  import { CREDENTIAL_STATUS_WORDS } from '../../../widgets/settings-sections/model/admin.js'
  import { toastMcpFailure } from '../../../widgets/settings-sections/model/feedback.js'
  import {
    mcpCatalogReads,
    mcpDetailReads,
  } from '../../../widgets/settings-sections/model/settings-reads.js'
  import ReadFailed from '../../../widgets/settings-sections/ui/ReadFailed.svelte'

  let { withToaster = true }: { withToaster?: boolean } = $props()

  const rawServer = $derived(page.url.searchParams.get('server') ?? '')
  const rawRequestParam = $derived(page.url.searchParams.get('request'))
  const serverId = $derived(validate(rawServer) ? rawServer.toLowerCase() : undefined)
  const requestId = $derived(
    rawRequestParam !== null && validate(rawRequestParam)
      ? rawRequestParam.toLowerCase()
      : undefined,
  )
  const hasInvalidRequest = $derived(rawRequestParam !== null && !requestId)

  const catalog = mcpCatalog()
  const detail = $derived(serverId && !hasInvalidRequest ? mcpServerDetail(serverId) : undefined)
  let connectOpen = $state(false)
  let attaching = $state(false)
  let attachedDiscovery: McpDiscoveryOutcome | undefined = $state()

  async function refresh(): Promise<void> {
    if (!serverId) return
    await Promise.all([mcpDetailReads.refresh(serverId), mcpCatalogReads.refresh()])
  }

  async function attachCredential(credentialId: string): Promise<void> {
    if (!requestId || attaching) return
    attaching = true
    try {
      const attached = await attachMcpCredential({ requestId, credentialId })
      attachedDiscovery = attached.discovery
      await refresh()
      toast('認証情報をチャット依頼に紐付けました', { variant: 'success', duration: 4000 })
    } catch (error) {
      toastMcpFailure(
        {
          refused: '既存の認証情報を紐付けられませんでした',
          unknown: '既存の認証情報を紐付けられたか分かりません',
        },
        error,
      )
    } finally {
      attaching = false
    }
  }
</script>

<main class="mx-auto flex min-h-dvh w-full max-w-2xl flex-col justify-center gap-6 px-4 py-8">
  <header class="flex flex-col gap-1">
    <h1 class="type-2xl font-semibold">MCP サーバー接続</h1>
    <p class="text-sm text-muted-foreground">
      チャットまたは管理リンクから指定された MCP サーバーへ認証情報を接続します。
    </p>
  </header>

  {#if !serverId}
    <Callout.Root variant="destructive">
      <Callout.Title>接続先の MCP サーバーが指定されていません</Callout.Title>
      <Callout.Description>
        接続先のリンクが不完全です。MCP 設定画面から対象サーバーを選んで接続してください。
      </Callout.Description>
    </Callout.Root>
  {:else if hasInvalidRequest}
    <Callout.Root variant="destructive">
      <Callout.Title>接続リクエストのパラメータが不正です</Callout.Title>
      <Callout.Description>
        接続リンクの形式が正しくありません。元のチャットから最新のリンクを開き直すか、MCP
        設定画面から接続してください。
      </Callout.Description>
    </Callout.Root>
  {:else if detail?.error}
    <ReadFailed
      title="MCP サーバーを読み込めませんでした"
      error={detail.error}
      onretry={() => mcpDetailReads.refresh(serverId)}
    />
  {:else if catalog.error}
    <ReadFailed
      title="MCP クライアント設定を読み込めませんでした"
      error={catalog.error}
      onretry={() => mcpCatalogReads.refresh()}
    />
  {:else if detail?.current}
    {const data = $derived(detail.current)}
    {const server = $derived(data.server)}
    {const activeCredentials = $derived(
      data.credentials.filter((item) => item.status === 'active'),
    )}

    <section
      class="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-card p-5"
    >
      <div class="flex min-w-0 items-center gap-3.5">
        <McpServerIcon
          name={server.name}
          endpoint={server.endpoint}
          iconDataUrl={server.iconDataUrl}
          size="lg"
          decorative
        />
        <div class="flex min-w-0 flex-col gap-1">
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="type-lg font-semibold">{server.name}</h2>
            <Badge variant={activeCredentials.length > 0 ? 'live' : 'neutral'}>
              {activeCredentials.length > 0 ? '接続済み' : '未接続'}
            </Badge>
          </div>
          <p class="mono-xs break-all text-muted-foreground">{server.endpoint}</p>
        </div>
      </div>

      <Button
        type="button"
        disabled={catalog.loading || !catalog.current}
        onclick={() => (connectOpen = true)}
      >
        {catalog.loading && !catalog.current
          ? '設定を確認中…'
          : activeCredentials.length > 0
            ? 'OAuth で再接続'
            : 'OAuth で接続'}
      </Button>
    </section>

    {#if requestId}
      <Callout.Root variant="live">
        <Callout.Title>チャットからのツール取得リクエストに紐付きます</Callout.Title>
        <Callout.Description>
          認可または既存認証情報の紐付けが完了すると、ツール一覧の取得のみが自動で再開され、元の会話に確認用の提案が届きます。認可だけではエージェントへツールは割り当てられません。
        </Callout.Description>
      </Callout.Root>
    {/if}

    {#if attachedDiscovery}
      <Callout.Root variant={attachedDiscovery === 'failed' ? 'destructive' : 'live'}>
        <Callout.Title>ツール一覧取得の結果</Callout.Title>
        <Callout.Description>{MCP_DISCOVERY_OUTCOME_WORDS[attachedDiscovery]}</Callout.Description>
      </Callout.Root>
    {/if}

    {#if requestId && activeCredentials.length > 0}
      {const primaryCredential = $derived(activeCredentials[0])}
      {#if primaryCredential}
        <Card.Root>
          <Card.Header>
            <Card.Title level={2}>既存の認証情報でツール取得を再開</Card.Title>
            <Card.Description>
              すでに有効な認証情報がある場合は、新しく認可し直さずにツール一覧取得のみを再開できます。
            </Card.Description>
          </Card.Header>
          <Card.Content class="flex flex-wrap items-center justify-between gap-3">
            <span class="text-sm text-muted-foreground">
              {MCP_CREDENTIAL_KIND_WORDS[primaryCredential.kind]}・{
                CREDENTIAL_STATUS_WORDS[primaryCredential.status]
              }
            </span>
            <Button
              type="button"
              variant="secondary"
              disabled={attaching}
              onclick={() => void attachCredential(primaryCredential.credentialId)}
            >
              {attaching ? '再開中…' : '既存の認証情報で再開'}
            </Button>
          </Card.Content>
        </Card.Root>
      {/if}
    {/if}

    {#if catalog.current}
      <McpConnectDialog
        bind:open={connectOpen}
        server={data.server}
        clientMetadata={catalog.current.clientMetadata}
        credentials={data.credentials}
        {requestId}
        onconnected={refresh}
        onattached={(outcome) => {
          attachedDiscovery = outcome
        }}
      />
    {/if}
  {:else}
    <p class="text-sm text-muted-foreground">サーバー情報を読み込んでいます…</p>
  {/if}

  <nav aria-label="移動先" class="flex flex-wrap gap-2">
    {#if serverId}
      <a
        href={resolve(settingsHash({ section: 'mcp', serverId }))}
        class={buttonVariants({ variant: 'secondary' })}
      >
        このサーバーの MCP 設定を開く
      </a>
    {:else}
      <a
        href={resolve(settingsHash({ section: 'mcp' }))}
        class={buttonVariants({ variant: 'secondary' })}
      >
        MCP 設定を開く
      </a>
    {/if}
    <a href={resolve('/(app)')} class={buttonVariants({ variant: 'ghost' })}>
      ワークスペースへ戻る
    </a>
  </nav>

  {#if withToaster}
    <Toaster />
  {/if}
</main>
