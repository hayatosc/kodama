<script lang="ts">
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { validate } from 'uuid'
  import { answerWithin, LONG_ANSWER_MS } from '#shared/api/answer-within.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { settingsHash } from '#shared/config/settings-route.js'
  import {
    mcpConnectionStatus,
    MCP_DISCOVERY_OUTCOME_WORDS,
    type McpDiscoveryOutcome,
  } from '#shared/lib/mcp.js'
  import { Button, buttonVariants } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import { Loading } from '#shared/ui/loading/index.js'
  import { Toaster, toast } from '#shared/ui/toast/index.js'
  import { attachMcpCredential, mcpCatalog, mcpServerDetail } from '../api/settings.remote.js'
  import { toastMcpFailure } from '../model/feedback.js'
  import { refreshServer, ATTACH_FAILURE, toastAttached } from '../model/mcp-actions.js'
  import { mcpCatalogReads, mcpDetailReads } from '../model/settings-reads.js'
  import McpConnectDialog from './McpConnectDialog.svelte'
  import McpCredentialPicker from './McpCredentialPicker.svelte'
  import McpServerIdentity from './McpServerIdentity.svelte'
  import ReadFailed from './ReadFailed.svelte'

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
    await refreshServer(serverId)
  }

  async function attachCredential(credentialId: string): Promise<void> {
    if (!requestId || attaching) return
    attaching = true
    try {
      const attached = await answerWithin(
        attachMcpCredential({ requestId, credentialId }),
        LONG_ANSWER_MS,
      )
      attachedDiscovery = attached.discovery
      await refresh()
      toastAttached()
    } catch (error) {
      toastMcpFailure(ATTACH_FAILURE, error)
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
    {const status = $derived(mcpConnectionStatus(data.credentials))}

    <section
      class="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-card p-5"
    >
      <McpServerIdentity {server} {status} />

      {#if !attachedDiscovery}
        <Button
          type="button"
          disabled={catalog.loading || !catalog.current || attaching}
          onclick={() => (connectOpen = true)}
        >
          {catalog.loading && !catalog.current
            ? '設定を確認中…'
            : catalog.current?.clientMetadata === null
              ? '接続方法を選ぶ'
              : status !== 'unconnected'
                ? 'OAuth で再接続'
                : 'OAuth で接続'}
        </Button>
      {/if}
    </section>

    {#if requestId && !attachedDiscovery}
      <Callout.Root variant="live">
        <Callout.Title>チャットの依頼を再開します</Callout.Title>
        <Callout.Description>
          接続するとツール一覧を取得し、元の会話に確認のメッセージを送ります。ツールを使えるようにするには、会話で承認してください。
        </Callout.Description>
      </Callout.Root>
    {/if}

    {#if attachedDiscovery}
      <Callout.Root variant={attachedDiscovery === 'failed' ? 'destructive' : 'live'}>
        <Callout.Title>ツール一覧取得の結果</Callout.Title>
        <Callout.Description>{MCP_DISCOVERY_OUTCOME_WORDS[attachedDiscovery]}</Callout.Description>
      </Callout.Root>
    {/if}

    {#if requestId && !attachedDiscovery}
      <McpCredentialPicker credentials={data.credentials} {attaching} onattach={attachCredential} />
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
    <Loading
      label="サーバー情報を読み込んでいます…"
      onretry={() => Promise.all([catalog, ...(detail ? [detail] : [])].map(readAgain))}
    />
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
    <a href={resolve('/(workspace)')} class={buttonVariants({ variant: 'ghost' })}>
      ワークスペースへ戻る
    </a>
  </nav>

  {#if withToaster}
    <Toaster />
  {/if}
</main>
