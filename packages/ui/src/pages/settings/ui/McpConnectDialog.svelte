<script lang="ts">
  import { untrack } from 'svelte'
  import * as v from 'valibot'
  import { reasonOf } from '#shared/lib/failure.js'
  import {
    MCP_CALLBACK_OUTCOME_WORDS,
    MCP_CREDENTIAL_KIND_WORDS,
    MCP_OAUTH_BROADCAST_CHANNEL,
    McpOAuthBroadcastSchema,
    mcpFailureWords,
    type McpClientDocument,
    type McpDiscoveryOutcome,
    type McpOAuthBroadcast,
    type McpOAuthStart,
    type McpServer,
    type McpServerCredential,
  } from '#shared/lib/mcp.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button, buttonVariants } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import { Spinner } from '#shared/ui/spinner/index.js'
  import { Toaster, toast } from '#shared/ui/toast/index.js'
  import {
    addMcpServer,
    attachMcpCredential,
    beginMcpOAuth,
    cancelMcpOAuth,
    configureMcpClient,
    saveMcpBearer,
    saveMcpInitialToken,
    syncMcpServer,
  } from '../api/settings.remote.js'
  import { CREDENTIAL_STATUS_WORDS, formatTime } from '../model/admin.js'
  import { toastMcpFailure } from '../model/feedback.js'
  import { mcpCatalogReads, mcpDetailReads } from '../model/settings-reads.js'
  import McpServerIcon from './McpServerIcon.svelte'

  let {
    open = $bindable(false),
    server,
    clientMetadata,
    credentials = [],
    requestId,
    onconnected,
    onattached,
    onclose,
  }: {
    open?: boolean
    server?: McpServer
    clientMetadata: McpClientDocument | null
    credentials?: readonly McpServerCredential[]
    requestId?: string
    onconnected?: (serverId: string) => Promise<void> | void
    onattached?: (outcome: McpDiscoveryOutcome) => Promise<void> | void
    onclose?: () => void
  } = $props()

  let activeServer: McpServer | undefined = $state()
  let newName = $state('')
  let newEndpoint = $state('')
  let creating = $state(false)

  let starting = $state(false)
  let canceling = $state(false)
  let syncing = $state(false)
  let waitingForCallback = $state(false)
  let popupBlockedUrl: string | undefined = $state()
  let startError: string | undefined = $state()
  let pending: McpOAuthStart | undefined = $state()

  let scopeInput = $state('')
  let issuerInput = $state('')
  let initialTokenIdInput = $state('')

  let clientIssuer = $state('')
  let clientId = $state('')
  let clientMethod: 'none' | 'client_secret_basic' | 'client_secret_post' = $state('none')
  let clientSecret = $state('')
  let savingClient = $state(false)

  let initIssuer = $state('')
  let initRegEndpoint = $state('')
  let initSecret = $state('')
  let savingInitialToken = $state(false)

  let bearerSecret = $state('')
  let savingBearer = $state(false)

  let selectedAttachId = $state('')
  let attaching = $state(false)

  let dialogSession = 0
  let wasOpen = false
  let popupWindow: Window | null = null

  const activeCredentials = $derived(credentials.filter((item) => item.status === 'active'))
  const attachCredentialId = $derived(
    selectedAttachId && activeCredentials.some((item) => item.credentialId === selectedAttachId)
      ? selectedAttachId
      : (activeCredentials[0]?.credentialId ?? ''),
  )

  function resetDialogState(initialServer: McpServer | undefined): void {
    activeServer = initialServer
    newName = ''
    newEndpoint = ''
    creating = false
    starting = false
    canceling = false
    syncing = false
    waitingForCallback = false
    popupBlockedUrl = undefined
    startError = undefined
    pending = undefined
    scopeInput = ''
    issuerInput = ''
    initialTokenIdInput = ''
    clientIssuer = ''
    clientId = ''
    clientMethod = 'none'
    clientSecret = ''
    savingClient = false
    initIssuer = ''
    initRegEndpoint = ''
    initSecret = ''
    savingInitialToken = false
    bearerSecret = ''
    savingBearer = false
    selectedAttachId = ''
    attaching = false
    popupWindow = null
  }

  $effect(() => {
    const isOpen = open
    if (isOpen && !wasOpen) {
      wasOpen = true
      dialogSession += 1
      const currentSession = dialogSession
      const initialServer = untrack(() => server)
      const metadata = untrack(() => clientMetadata)
      resetDialogState(initialServer)
      if (initialServer && metadata !== null) {
        void startOAuth(initialServer.serverId, currentSession)
      }
    } else if (!isOpen && wasOpen) {
      wasOpen = false
      dialogSession += 1
      const leftoverPending = untrack(() => pending)
      if (leftoverPending) {
        pending = undefined
        void cancelMcpOAuth({
          authorizationUrl: leftoverPending.authorizationUrl,
          issuer: leftoverPending.consent.issuer,
        }).catch(() => undefined)
      }
      popupWindow = null
      untrack(() => onclose?.())
    }
  })

  $effect(() => {
    if (!open || typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel(MCP_OAUTH_BROADCAST_CHANNEL)
    const onMessage = (event: MessageEvent<unknown>): void => {
      const parsed = v.safeParse(McpOAuthBroadcastSchema, event.data)
      if (!parsed.success) return
      void handleOAuthBroadcast(parsed.output)
    }
    channel.addEventListener('message', onMessage)
    return () => {
      channel.removeEventListener('message', onMessage)
      channel.close()
    }
  })

  async function startOAuth(serverId: string, session = dialogSession): Promise<void> {
    if (starting) return
    starting = true
    startError = undefined
    popupBlockedUrl = undefined
    try {
      const started = await beginMcpOAuth({
        serverId,
        issuer: issuerInput.trim() || undefined,
        scope: scopeInput.trim() || undefined,
        initialTokenId: initialTokenIdInput.trim() || undefined,
        requestId,
      })
      if (session !== dialogSession) return
      pending = started
    } catch (error) {
      if (session !== dialogSession) return
      startError = mcpFailureWords(reasonOf(error))
      toastMcpFailure(
        {
          refused: 'OAuth 接続を開始できませんでした',
          unknown: 'OAuth 接続を開始できたか分かりません',
        },
        error,
      )
    } finally {
      if (session === dialogSession) starting = false
    }
  }

  async function submitNewServer(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (creating) return
    creating = true
    startError = undefined
    try {
      const created = await addMcpServer({
        name: newName.trim(),
        endpoint: newEndpoint.trim(),
      })
      activeServer = created
      await mcpCatalogReads.refresh()
      if (clientMetadata !== null) {
        await startOAuth(created.serverId)
      }
    } catch (error) {
      startError = mcpFailureWords(reasonOf(error))
      toastMcpFailure(
        {
          refused: 'MCP サーバーを追加できませんでした',
          unknown: 'MCP サーバーを追加できたか分かりません',
        },
        error,
      )
    } finally {
      creating = false
    }
  }

  function handleLaunchLink(event: MouseEvent): void {
    if (!pending) return
    const width = 560
    const height = 720
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2))
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2))
    const features = `popup=yes,width=${width},height=${height},left=${left},top=${top}`
    const opened = window.open(pending.authorizationUrl, 'kodama_mcp_oauth', features)
    if (opened) {
      event.preventDefault()
      opened.focus()
      popupWindow = opened
      waitingForCallback = true
      popupBlockedUrl = undefined
    } else {
      waitingForCallback = true
      popupBlockedUrl = pending.authorizationUrl
    }
  }

  async function finalizeServerSync(targetServerId: string): Promise<void> {
    syncing = true
    try {
      const synced = await syncMcpServer({ serverId: targetServerId, discover: true })
      activeServer = synced.server
      await Promise.all([mcpCatalogReads.refresh(), mcpDetailReads.refresh(targetServerId)])
      open = false
      toast(
        `「${synced.server.name}」を接続し、${synced.tools.length} 件のツールを ${synced.assignedAgents} 件のエージェントへ同期しました`,
        { variant: 'success', duration: 4000 },
      )
      await onconnected?.(targetServerId)
    } catch (error) {
      startError = mcpFailureWords(reasonOf(error))
      toastMcpFailure(
        {
          refused: '認証後のツール同期を完了できませんでした',
          unknown: '認証後のツール同期を完了できたか分かりません',
        },
        error,
      )
    } finally {
      syncing = false
    }
  }

  async function handleOAuthBroadcast(message: McpOAuthBroadcast): Promise<void> {
    if (!open || !pending) return
    const targetServerId = pending.consent.serverId
    pending = undefined
    waitingForCallback = false
    popupBlockedUrl = undefined
    popupWindow = null

    if (message.outcome === 'completed') {
      if (requestId) {
        await Promise.all([mcpCatalogReads.refresh(), mcpDetailReads.refresh(targetServerId)])
        open = false
        toast('OAuth 認可が完了しました', { variant: 'success', duration: 4000 })
        await onattached?.(message.discovery ?? 'discovered')
        await onconnected?.(targetServerId)
        return
      }
      await finalizeServerSync(targetServerId)
      return
    }

    const words = MCP_CALLBACK_OUTCOME_WORDS[message.outcome]
    startError = words.description
    toast(words.title, {
      description: words.description,
      variant: words.tone === 'destructive' ? 'destructive' : undefined,
      duration: 6000,
    })
  }

  async function cancelCurrentFlow(): Promise<void> {
    if (canceling || syncing) return
    if (popupWindow && !popupWindow.closed) popupWindow.close()
    if (!pending) {
      open = false
      return
    }
    canceling = true
    const currentPending = pending
    pending = undefined
    try {
      await cancelMcpOAuth({
        authorizationUrl: currentPending.authorizationUrl,
        issuer: currentPending.consent.issuer,
      })
      open = false
      toast('OAuth 認可をキャンセルしました')
    } catch (error) {
      toastMcpFailure(
        {
          refused: 'OAuth 認可のキャンセル記録に失敗しました',
          unknown: 'OAuth 認可をキャンセルできたか分かりません',
        },
        error,
      )
    } finally {
      canceling = false
      open = false
    }
  }

  async function submitPreregisteredClient(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!activeServer || savingClient) return
    savingClient = true
    try {
      await configureMcpClient({
        serverId: activeServer.serverId,
        issuer: clientIssuer.trim(),
        clientId: clientId.trim(),
        method: clientMethod,
        secret: clientMethod === 'none' ? undefined : clientSecret,
      })
      clientSecret = ''
      toast('事前登録 OAuth クライアントを保存しました', { variant: 'success', duration: 4000 })
      await startOAuth(activeServer.serverId)
    } catch (error) {
      toastMcpFailure(
        {
          refused: '事前登録クライアントを保存できませんでした',
          unknown: '事前登録クライアントを保存できたか分かりません',
        },
        error,
      )
    } finally {
      savingClient = false
    }
  }

  async function submitInitialToken(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!activeServer || savingInitialToken) return
    savingInitialToken = true
    try {
      const saved = await saveMcpInitialToken({
        serverId: activeServer.serverId,
        issuer: initIssuer.trim(),
        registrationEndpoint: initRegEndpoint.trim(),
        secret: initSecret,
      })
      initSecret = ''
      initialTokenIdInput = saved.credentialId
      toast('初期登録トークンを保存しました', { variant: 'success', duration: 4000 })
      await startOAuth(activeServer.serverId)
    } catch (error) {
      toastMcpFailure(
        {
          refused: '初期登録トークンを保存できませんでした',
          unknown: '初期登録トークンを保存できたか分かりません',
        },
        error,
      )
    } finally {
      savingInitialToken = false
    }
  }

  async function submitBearer(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!activeServer || savingBearer) return
    savingBearer = true
    try {
      await saveMcpBearer({
        serverId: activeServer.serverId,
        secret: bearerSecret,
      })
      bearerSecret = ''
      if (requestId) {
        await Promise.all([
          mcpCatalogReads.refresh(),
          mcpDetailReads.refresh(activeServer.serverId),
        ])
        open = false
        toast('Bearer トークンを登録しました', { variant: 'success', duration: 4000 })
        await onconnected?.(activeServer.serverId)
        return
      }
      await finalizeServerSync(activeServer.serverId)
    } catch (error) {
      toastMcpFailure(
        {
          refused: 'Bearer トークンを登録できませんでした',
          unknown: 'Bearer トークンを登録できたか分かりません',
        },
        error,
      )
    } finally {
      savingBearer = false
    }
  }

  async function attachExisting(): Promise<void> {
    if (!requestId || !attachCredentialId || !activeServer || attaching) return
    attaching = true
    try {
      const attached = await attachMcpCredential({
        requestId,
        credentialId: attachCredentialId,
      })
      await Promise.all([mcpCatalogReads.refresh(), mcpDetailReads.refresh(activeServer.serverId)])
      open = false
      toast('認証情報をチャット依頼に紐付けました', { variant: 'success', duration: 4000 })
      await onattached?.(attached.discovery)
      await onconnected?.(activeServer.serverId)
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

<Dialog.Root bind:open>
  <Dialog.Content closedby={syncing ? 'none' : 'any'}>
    <Dialog.Header>
      <div class="flex items-center gap-3">
        {#if activeServer}
          <McpServerIcon
            name={activeServer.name}
            endpoint={activeServer.endpoint}
            iconDataUrl={activeServer.iconDataUrl}
            decorative
          />
        {/if}
        <div class="flex min-w-0 flex-1 flex-col gap-1.5">
          <Dialog.Title>
            {activeServer ? `${activeServer.name} に接続` : 'MCP サーバーを接続'}
          </Dialog.Title>
          <Dialog.Description class={activeServer ? 'mono-xs break-all' : undefined}>
            {activeServer
              ? activeServer.endpoint
              : '公開 HTTPS の MCP サーバーを登録し、OAuth 2.1 認可とツール同期を続けて実行します。'}
          </Dialog.Description>
        </div>
      </div>
    </Dialog.Header>

    <div class="flex flex-col gap-4">
      {#if startError}
        <Callout.Root variant="destructive">
          <Callout.Title>接続の準備を完了できませんでした</Callout.Title>
          <Callout.Description>{startError}</Callout.Description>
        </Callout.Root>
      {/if}

      {#if !activeServer}
        <form class="flex flex-col gap-3" onsubmit={(event) => void submitNewServer(event)}>
          <Field.Root>
            <Field.Label>表示名</Field.Label>
            <Input
              name="mcpName"
              required
              placeholder="Linear"
              bind:value={newName}
              readonly={creating}
              autofocus
            />
          </Field.Root>
          <Field.Root>
            <Field.Label>エンドポイント URL</Field.Label>
            <Input
              name="mcpEndpoint"
              type="url"
              required
              placeholder="https://mcp.example.com/v1"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              bind:value={newEndpoint}
              readonly={creating}
            />
          </Field.Root>
          <Dialog.Footer>
            <Button
              type="button"
              variant="ghost"
              disabled={creating}
              onclick={() => (open = false)}
            >
              キャンセル
            </Button>
            <Button
              type="submit"
              disabled={creating || newName.trim().length === 0 || newEndpoint.trim().length === 0}
            >
              {creating ? '登録中…' : '次へ（OAuth で接続）'}
            </Button>
          </Dialog.Footer>
        </form>
      {:else if syncing}
        <div
          class="flex flex-col items-center justify-center gap-3 rounded-lg border bg-muted/40 p-6 text-center"
        >
          <Spinner label="ツールとアイコンを取得してエージェントへ同期しています…" />
          <p class="text-sm font-semibold">ツールとアイコンを取得中…</p>
          <p class="text-xs text-muted-foreground">
            検閲完了後、稼働中の全エージェントへ自動的に利用可能になります。
          </p>
        </div>
      {:else if clientMetadata === null}
        <Callout.Root variant="destructive">
          <Callout.Title>OAuth 接続は現在無効です</Callout.Title>
          <Callout.Description>
            <code class="mono-xs">KODAMA_UI_ORIGIN</code> が未設定か公開 HTTPS ではないため、Web UI からの
            OAuth 接続を開始できません。固定 Bearer トークンを利用してください。
          </Callout.Description>
        </Callout.Root>
      {:else if starting && !pending}
        <div class="flex items-center gap-3 rounded-lg border bg-muted/40 p-5">
          <Spinner label="認可リクエストを準備しています…" />
          <div class="flex flex-col gap-0.5 text-sm">
            <span class="font-semibold">OAuth 認可を準備しています…</span>
            <span class="text-xs text-muted-foreground">
              サーバーの Protected Resource Metadata を確認しています。
            </span>
          </div>
        </div>
      {:else if pending}
        <div class="flex flex-col gap-3 rounded-lg border bg-muted/40 p-4 text-sm">
          <div class="flex items-center justify-between gap-2">
            <h3 class="font-semibold">認可内容の確認</h3>
            <Badge variant={waitingForCallback ? 'running' : 'neutral'}>
              {waitingForCallback ? 'ポップアップで認可待ち' : '開始前'}
            </Badge>
          </div>
          <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
            <dt class="text-muted-foreground">接続先リソース</dt>
            <dd class="mono-xs break-all">{pending.consent.resource}</dd>
            <dt class="text-muted-foreground">認可サーバー</dt>
            <dd class="mono-xs break-all">{pending.consent.issuer}</dd>
            <dt class="text-muted-foreground">クライアント ID</dt>
            <dd class="mono-xs break-all">{pending.consent.clientId}</dd>
            <dt class="text-muted-foreground">要求スコープ</dt>
            <dd class="mono-xs break-all">{pending.consent.scope || '（指定なし）'}</dd>
            <dt class="text-muted-foreground">コールバック先</dt>
            <dd class="mono-xs break-all">{pending.consent.redirectUri}</dd>
            <dt class="text-muted-foreground">有効期限</dt>
            <dd>{formatTime(pending.expiresAt)}</dd>
          </dl>

          {#if popupBlockedUrl}
            <Callout.Root>
              <Callout.Title>ポップアップがブロックされました</Callout.Title>
              <Callout.Description>
                ブラウザでポップアップが許可されていない場合は、下のリンクから新しいタブで認可ページを開いてください。
              </Callout.Description>
            </Callout.Root>
          {/if}

          <div class="flex flex-wrap items-center gap-2 pt-1">
            <!-- eslint-disable svelte/no-navigation-without-resolve -->
            <a
              href={pending.authorizationUrl}
              target="_blank"
              rel="external noopener noreferrer"
              class={buttonVariants()}
              onclick={handleLaunchLink}
            >
              {waitingForCallback ? '認可ページをもう一度開く' : '認可サーバーへ進む'}
            </a>
            <!-- eslint-enable svelte/no-navigation-without-resolve -->
            {#if waitingForCallback}
              <Button
                type="button"
                variant="secondary"
                disabled={syncing}
                onclick={() => activeServer && void finalizeServerSync(activeServer.serverId)}
              >
                状態を更新して同期
              </Button>
            {/if}
            <Button
              type="button"
              variant="ghost"
              disabled={canceling}
              onclick={() => void cancelCurrentFlow()}
            >
              {canceling ? 'キャンセル中…' : 'キャンセル'}
            </Button>
          </div>
        </div>
      {/if}

      {#if activeServer && !syncing}
        <details class="rounded-lg border px-3.5 py-2.5 text-sm">
          <summary class="cursor-pointer font-semibold select-none">
            高度な認証設定（Bearer トークン / 事前登録クライアント / DCR）
          </summary>
          <div class="mt-4 flex flex-col gap-5">
            {#if clientMetadata !== null}
              <form
                class="flex flex-col gap-3"
                onsubmit={(event) => {
                  event.preventDefault()
                  if (activeServer) void startOAuth(activeServer.serverId)
                }}
              >
                <p class="text-xs font-semibold text-muted-foreground">
                  スコープ・Issuer を指定して再開始
                </p>
                <div class="grid gap-3 sm:grid-cols-2">
                  <Field.Root>
                    <Field.Label>要求スコープ</Field.Label>
                    <Input
                      name="oauthScope"
                      placeholder="read write"
                      autocorrect="off"
                      autocapitalize="none"
                      spellcheck="false"
                      bind:value={scopeInput}
                      readonly={starting}
                    />
                  </Field.Root>
                  <Field.Root>
                    <Field.Label>Issuer URL</Field.Label>
                    <Input
                      name="oauthIssuer"
                      type="url"
                      placeholder="https://auth.example.com"
                      autocorrect="off"
                      autocapitalize="none"
                      spellcheck="false"
                      bind:value={issuerInput}
                      readonly={starting}
                    />
                  </Field.Root>
                </div>
                <Field.Root>
                  <Field.Label>初期登録トークン ID</Field.Label>
                  <Input
                    name="initialTokenId"
                    placeholder="保存済みクレデンシャル UUID"
                    autocorrect="off"
                    autocapitalize="none"
                    spellcheck="false"
                    bind:value={initialTokenIdInput}
                    readonly={starting}
                  />
                </Field.Root>
                <div>
                  <Button type="submit" size="sm" variant="secondary" disabled={starting}>
                    {starting ? '準備中…' : '指定値で OAuth を開始'}
                  </Button>
                </div>
              </form>

              <form
                class="flex flex-col gap-3 border-t pt-4"
                onsubmit={(event) => void submitPreregisteredClient(event)}
              >
                <p class="text-xs font-semibold text-muted-foreground">
                  事前登録 OAuth クライアントを保存
                </p>
                <div class="grid gap-3 sm:grid-cols-2">
                  <Field.Root>
                    <Field.Label>Issuer URL</Field.Label>
                    <Input
                      name="clientIssuer"
                      type="url"
                      required
                      placeholder="https://auth.example.com"
                      autocorrect="off"
                      autocapitalize="none"
                      spellcheck="false"
                      bind:value={clientIssuer}
                      readonly={savingClient}
                    />
                  </Field.Root>
                  <Field.Root>
                    <Field.Label>クライアント ID</Field.Label>
                    <Input
                      name="clientId"
                      required
                      autocorrect="off"
                      autocapitalize="none"
                      spellcheck="false"
                      bind:value={clientId}
                      readonly={savingClient}
                    />
                  </Field.Root>
                  <Field.Root>
                    <Field.Label>トークン認証方式</Field.Label>
                    <Select.Root bind:value={clientMethod} disabled={savingClient}>
                      <Select.Item value="none">none（公開クライアント）</Select.Item>
                      <Select.Item value="client_secret_basic">client_secret_basic</Select.Item>
                      <Select.Item value="client_secret_post">client_secret_post</Select.Item>
                    </Select.Root>
                  </Field.Root>
                  {#if clientMethod !== 'none'}
                    <Field.Root>
                      <Field.Label>クライアントシークレット</Field.Label>
                      <Input
                        name="clientSecret"
                        type="password"
                        autocomplete="off"
                        required
                        bind:value={clientSecret}
                        readonly={savingClient}
                      />
                    </Field.Root>
                  {/if}
                </div>
                <div>
                  <Button type="submit" size="sm" variant="secondary" disabled={savingClient}>
                    {savingClient ? '保存中…' : 'クライアントを保存して開始'}
                  </Button>
                </div>
              </form>

              <form
                class="flex flex-col gap-3 border-t pt-4"
                onsubmit={(event) => void submitInitialToken(event)}
              >
                <p class="text-xs font-semibold text-muted-foreground">
                  DCR 初期登録トークンを保存
                </p>
                <div class="grid gap-3 sm:grid-cols-2">
                  <Field.Root>
                    <Field.Label>Issuer URL</Field.Label>
                    <Input
                      name="initIssuer"
                      type="url"
                      required
                      placeholder="https://auth.example.com"
                      autocorrect="off"
                      autocapitalize="none"
                      spellcheck="false"
                      bind:value={initIssuer}
                      readonly={savingInitialToken}
                    />
                  </Field.Root>
                  <Field.Root>
                    <Field.Label>登録エンドポイント</Field.Label>
                    <Input
                      name="initRegEndpoint"
                      type="url"
                      required
                      placeholder="https://auth.example.com/register"
                      autocorrect="off"
                      autocapitalize="none"
                      spellcheck="false"
                      bind:value={initRegEndpoint}
                      readonly={savingInitialToken}
                    />
                  </Field.Root>
                </div>
                <Field.Root>
                  <Field.Label>初期登録トークン</Field.Label>
                  <Input
                    name="initSecret"
                    type="password"
                    autocomplete="off"
                    required
                    bind:value={initSecret}
                    readonly={savingInitialToken}
                  />
                </Field.Root>
                <div>
                  <Button type="submit" size="sm" variant="secondary" disabled={savingInitialToken}>
                    {savingInitialToken ? '保存中…' : '初期トークンを保存して開始'}
                  </Button>
                </div>
              </form>
            {/if}

            <form
              class="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-end"
              onsubmit={(event) => void submitBearer(event)}
            >
              <Field.Root class="flex-1">
                <Field.Label>固定 Bearer トークン</Field.Label>
                <Input
                  name="bearerSecret"
                  type="password"
                  autocomplete="off"
                  required
                  bind:value={bearerSecret}
                  readonly={savingBearer}
                />
              </Field.Root>
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                disabled={savingBearer || bearerSecret.trim().length === 0}
              >
                {savingBearer ? '登録中…' : 'Bearer を登録して同期'}
              </Button>
            </form>
          </div>
        </details>
      {/if}

      {#if activeServer && requestId && activeCredentials.length > 0 && !syncing}
        <div class="flex flex-col gap-2.5 rounded-lg border bg-muted/30 p-3.5 text-sm">
          <p class="font-semibold">既存の認証情報でツール取得を再開</p>
          <div class="flex flex-col gap-2 sm:flex-row sm:items-end">
            <Field.Root class="flex-1">
              <Field.Label>使用する認証情報</Field.Label>
              <Select.Root bind:value={selectedAttachId} disabled={attaching}>
                {#each activeCredentials as item (item.credentialId)}
                  <Select.Item value={item.credentialId}>
                    {MCP_CREDENTIAL_KIND_WORDS[item.kind]}・{CREDENTIAL_STATUS_WORDS[
                      item.status
                    ]}（rev {item.revision}）
                  </Select.Item>
                {/each}
              </Select.Root>
            </Field.Root>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={attaching || !attachCredentialId}
              onclick={() => void attachExisting()}
            >
              {attaching ? '再開中…' : 'この認証情報で再開'}
            </Button>
          </div>
        </div>
      {/if}
    </div>
    <Toaster />
  </Dialog.Content>
</Dialog.Root>
