<script lang="ts">
  import { untrack } from 'svelte'
  import { on } from 'svelte/events'
  import * as v from 'valibot'
  import { answerWithin, LONG_ANSWER_MS } from '#shared/api/answer-within.js'
  import { watch } from '#shared/lib/effects/index.js'
  import {
    findMcpPreset,
    MCP_CALLBACK_OUTCOME_WORDS,
    MCP_OAUTH_BROADCAST_CHANNEL,
    MCP_SYNC_OUTCOME_WORDS,
    McpOAuthBroadcastSchema,
    type McpClientDocument,
    type McpDiscoveryOutcome,
    type McpOAuthBroadcast,
    type McpOAuthStart,
    type McpServer,
    type McpServerCredential,
    type McpSetup,
  } from '#shared/lib/mcp.js'
  import * as Accordion from '#shared/ui/accordion/index.js'
  import { Button } from '#shared/ui/button/index.js'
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
    connectPublicMcpServer,
    saveMcpBearer,
    saveMcpInitialToken,
    syncMcpServer,
  } from '../api/settings.remote.js'
  import { mcpFailureMessage } from '../model/feedback.js'
  import { ATTACH_FAILURE, toastAttached } from '../model/mcp-actions.js'
  import { launchMcpAuthorization } from '../model/mcp-authorization.js'
  import { mcpCatalogReads, mcpDetailReads } from '../model/settings-reads.js'
  import McpCredentialPicker from './McpCredentialPicker.svelte'
  import McpServerFields from './McpServerFields.svelte'
  import McpServerIcon from './McpServerIcon.svelte'
  import UrlField from './UrlField.svelte'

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

  const authGroup = $props.id()

  let activeServer: McpServer | undefined = $state(untrack(() => server))
  let newName = $state('')
  let newEndpoint = $state('')
  let creating = $state(false)

  let starting = $state(untrack(() => open && server !== undefined && clientMetadata !== null))
  let canceling = $state(false)
  let syncing = $state(false)
  let syncRetryNeeded = $state(false)
  let syncRetryCredentialId: string | undefined = $state()
  let syncRetryTransactionId: string | undefined = $state()
  const syncFailure = {
    title: '認証後のツール同期を完了できませんでした',
    description: MCP_SYNC_OUTCOME_WORDS.failed,
  }
  let startError = $state.raw<{
    title: string
    description: string
    tone?: 'live' | 'neutral' | 'destructive'
  }>()
  let pending: McpOAuthStart | undefined = $state()
  let setup = $state.raw<McpSetup>()
  const github = $derived(activeServer && findMcpPreset(activeServer.endpoint)?.id === 'github')

  let scopeInput = $state('')
  let issuerInput = $state('')
  let initialTokenIdInput = $state('')

  let clientIssuer = $state('')
  let clientId = $state('')
  let clientMethod: 'none' | 'client_secret_basic' | 'client_secret_post' = $state('none')
  let clientSecret = $derived.by(() => {
    void open
    return ''
  })
  let savingClient = $state(false)

  let initIssuer = $state('')
  let initRegEndpoint = $state('')
  let initSecret = $derived.by(() => {
    void open
    return ''
  })
  let savingInitialToken = $state(false)

  let bearerSecret = $derived.by(() => {
    void open
    return ''
  })
  let savingBearer = $state(false)

  let selectedAttachId = $state('')
  let attaching = $state(false)

  let ended = false
  let oauthAttempt = 0

  function isCurrent(expectedServerId?: string, attempt?: number): boolean {
    if (ended || !open) return false
    if (attempt !== undefined && attempt !== oauthAttempt) return false
    return expectedServerId === undefined || activeServer?.serverId === expectedServerId
  }

  async function cancelAuthorization(started: McpOAuthStart) {
    try {
      return await answerWithin(
        cancelMcpOAuth({
          authorizationUrl: started.authorizationUrl,
          issuer: started.consent.issuer,
        }),
      )
    } catch (error) {
      const { title, description } = mcpFailureMessage(
        {
          refused: 'OAuth 認可のキャンセル記録に失敗しました',
          unknown: 'OAuth 認可をキャンセルできたか分かりません',
        },
        error,
      )
      toast(title, { description, variant: 'destructive', duration: 6000 })
      return undefined
    }
  }

  watch(
    () => open,
    (isOpen) => {
      if (!isOpen) return
      if (activeServer && starting) void authorize(activeServer)
      return () => {
        ended = true
        if (pending) void cancelAuthorization(pending)
        if (!open) onclose?.()
      }
    },
  )

  watch(
    () => open,
    (isOpen) => {
      if (!isOpen) return
      const channel = new BroadcastChannel(MCP_OAUTH_BROADCAST_CHANNEL)
      const stop = on(channel, 'message', (event) => {
        if (!(event instanceof MessageEvent)) return
        const parsed = v.safeParse(McpOAuthBroadcastSchema, event.data)
        if (!parsed.success) return
        void handleOAuthBroadcast(parsed.output)
      })
      return () => {
        stop()
        channel.close()
      }
    },
  )

  watch(
    () => (open ? pending : undefined),
    (currentPending) => {
      if (!currentPending) return
      const delay = Math.max(0, currentPending.expiresAt - Date.now())
      const timer = setTimeout(() => {
        if (pending?.transactionId !== currentPending.transactionId) return
        oauthAttempt += 1
        pending = undefined
        startError = {
          title: '認可セッションの有効期限が切れました',
          description: 'もう一度 OAuth 接続を開始してください。',
        }
      }, delay)
      return () => clearTimeout(timer)
    },
  )

  async function startOAuth(targetServerId: string, issuer?: string): Promise<void> {
    if (!activeServer || starting || !isCurrent(targetServerId)) return
    const previousPending = pending
    setup = undefined
    pending = undefined
    starting = true
    startError = undefined
    syncRetryNeeded = false
    syncRetryCredentialId = undefined
    syncRetryTransactionId = undefined
    await authorize(activeServer, issuer, previousPending)
  }

  async function authorize(
    { serverId: targetServerId, revision: expectedRevision }: McpServer,
    issuer?: string,
    previousPending?: McpOAuthStart,
  ): Promise<void> {
    const targetRequestId = requestId
    oauthAttempt += 1
    const attempt = oauthAttempt
    try {
      if (previousPending) {
        await cancelAuthorization(previousPending)
        if (!isCurrent(targetServerId, attempt)) return
      }
      const started = await answerWithin(
        beginMcpOAuth({
          serverId: targetServerId,
          expectedRevision,
          issuer: (issuer ?? issuerInput.trim()) || undefined,
          scope: scopeInput.trim() || undefined,
          initialTokenId: initialTokenIdInput.trim() || undefined,
          requestId: targetRequestId,
        }),
        LONG_ANSWER_MS,
      )
      if (!isCurrent(targetServerId, attempt)) {
        if (!('setup' in started)) await cancelAuthorization(started)
        return
      }
      if ('setup' in started) {
        setup = started
        if (started.setup === 'client') {
          clientIssuer = started.issuer
          clientMethod = started.method
          scopeInput = started.scope
          clientSecret = ''
        }
        return
      }
      pending = started
      launchMcpAuthorization(started.authorizationUrl)
    } catch (error) {
      if (!isCurrent(targetServerId, attempt)) return
      startError = mcpFailureMessage(
        {
          refused: 'OAuth 接続を開始できませんでした',
          unknown: 'OAuth 接続を開始できたか分かりません',
        },
        error,
      )
    } finally {
      starting = false
    }
  }

  async function submitNewServer(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (creating) return
    const name = newName.trim()
    const endpoint = newEndpoint.trim()
    creating = true
    startError = undefined
    syncRetryNeeded = false
    syncRetryCredentialId = undefined
    syncRetryTransactionId = undefined
    try {
      const created = await answerWithin(addMcpServer({ name, endpoint }))
      await mcpCatalogReads.refresh()
      if (ended || !open || activeServer) return
      activeServer = created
      if (!isCurrent(created.serverId)) return
      if (clientMetadata !== null) {
        await startOAuth(created.serverId)
      }
    } catch (error) {
      if (!isCurrent()) return
      startError = mcpFailureMessage(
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

  async function finalizeServerSync(
    targetServerId: string,
    retryTarget?: { credentialId?: string; transactionId?: string },
  ): Promise<void> {
    if (!isCurrent(targetServerId)) return
    syncing = true
    syncRetryNeeded = false
    syncRetryCredentialId = retryTarget?.credentialId
    syncRetryTransactionId = retryTarget?.transactionId
    try {
      const synced = await answerWithin(
        syncMcpServer({
          serverId: targetServerId,
          ...(retryTarget?.credentialId ? { credentialId: retryTarget.credentialId } : {}),
          ...(retryTarget?.transactionId ? { transactionId: retryTarget.transactionId } : {}),
          discover: true,
          optIn: true,
        }),
        LONG_ANSWER_MS,
      )
      await Promise.allSettled([mcpCatalogReads.refresh(), mcpDetailReads.refresh(targetServerId)])
      if (!isCurrent(targetServerId)) return
      activeServer = synced.server

      if (synced.failedAgents > 0) {
        if (synced.committedAgents === 0) {
          syncRetryNeeded = true
          startError = syncFailure
          return
        }
        open = false
        toast(
          `「${synced.server.name}」を接続しましたが、${synced.failedAgents} 件のエージェントへの同期に失敗しました`,
          { variant: 'destructive', duration: 6000 },
        )
        await onconnected?.(targetServerId)
        return
      }

      syncRetryCredentialId = undefined
      syncRetryTransactionId = undefined
      open = false
      if (!synced.server.enabled) {
        toast(
          `「${synced.server.name}」の認証情報を保存しました（サーバーが無効のためエージェントへは未反映です）`,
          {
            description: MCP_SYNC_OUTCOME_WORDS.disabled,
            duration: 5000,
          },
        )
        await onconnected?.(targetServerId)
        return
      }
      if (synced.pendingAgents > 0) {
        toast(
          `「${synced.server.name}」を接続し、${synced.committedAgents} 件のエージェントへ保存しました（${synced.pendingAgents} 件は反映待ち）`,
          { variant: 'success' },
        )
      } else {
        toast(
          `「${synced.server.name}」を接続し、${synced.tools.length} 件のツールを ${synced.assignedAgents} 件のエージェントへ同期しました`,
          { variant: 'success' },
        )
      }
      await onconnected?.(targetServerId)
    } catch (error) {
      await Promise.allSettled([mcpCatalogReads.refresh(), mcpDetailReads.refresh(targetServerId)])
      if (!isCurrent(targetServerId)) return
      syncRetryNeeded = true
      startError = mcpFailureMessage(
        {
          refused: syncFailure.title,
          unknown: '認証後のツール同期を完了できたか分かりません',
        },
        error,
      )
    } finally {
      syncing = false
    }
  }

  async function handleOAuthBroadcast(message: McpOAuthBroadcast): Promise<void> {
    const currentPending = pending
    const targetRequestId = requestId
    if (!open || !currentPending || message.transactionId !== currentPending.transactionId) return
    const targetServerId = currentPending.consent.serverId
    if (!isCurrent(targetServerId)) return
    const attempt = oauthAttempt

    pending = undefined

    if (message.outcome === 'completed') {
      await Promise.allSettled([mcpCatalogReads.refresh(), mcpDetailReads.refresh(targetServerId)])
      if (!isCurrent(targetServerId, attempt)) return

      if (targetRequestId) {
        open = false
        toast('OAuth 認可が完了しました', { variant: 'success' })
        if (message.discovery) await onattached?.(message.discovery)
        await onconnected?.(targetServerId)
        return
      }

      if (message.sync === 'synced') {
        open = false
        toast('OAuth 認可とツール同期が完了しました', { variant: 'success' })
        await onconnected?.(targetServerId)
        return
      }

      if (message.sync === 'pending') {
        open = false
        toast('OAuth 認可は完了しました。エージェントへの反映待ちです', {
          description: MCP_SYNC_OUTCOME_WORDS.pending,
          duration: 5000,
        })
        await onconnected?.(targetServerId)
        return
      }

      if (message.sync === 'disabled') {
        open = false
        toast('OAuth 認可は完了しましたが、サーバーが無効のためエージェントへは未反映です', {
          description: MCP_SYNC_OUTCOME_WORDS.disabled,
          duration: 5000,
        })
        await onconnected?.(targetServerId)
        return
      }

      if (message.sync === 'partial') {
        open = false
        toast('OAuth 認可は完了しましたが、一部のエージェントへの同期に失敗しました', {
          description: MCP_SYNC_OUTCOME_WORDS.partial,
          variant: 'destructive',
          duration: 6000,
        })
        await onconnected?.(targetServerId)
        return
      }

      if (message.sync === 'failed') {
        syncRetryNeeded = true
        syncRetryCredentialId = undefined
        syncRetryTransactionId = message.transactionId
        startError = syncFailure
        await onconnected?.(targetServerId)
        return
      }

      await finalizeServerSync(targetServerId, { transactionId: message.transactionId })
      return
    }

    startError = MCP_CALLBACK_OUTCOME_WORDS[message.outcome]
  }

  async function cancelCurrentFlow(): Promise<void> {
    if (canceling || syncing) return
    if (!pending) {
      open = false
      return
    }
    const targetServerId = pending.consent.serverId
    canceling = true
    const currentPending = pending
    pending = undefined
    try {
      const cancelled = await cancelAuthorization(currentPending)
      if (!cancelled || !isCurrent(targetServerId)) return
      toast(
        cancelled.status === 'denied'
          ? 'OAuth 認可をキャンセルしました'
          : 'OAuth 認可ダイアログを閉じました',
      )
    } finally {
      if (!ended) {
        canceling = false
        open = false
      }
    }
  }

  async function submitPreregisteredClient(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!activeServer || savingClient) return
    const targetServerId = activeServer.serverId
    const issuer = clientIssuer.trim()
    const id = clientId.trim()
    const method = clientMethod
    const secret = method === 'none' ? undefined : clientSecret
    savingClient = true
    try {
      await answerWithin(
        configureMcpClient({
          serverId: targetServerId,
          expectedRevision: activeServer.revision,
          issuer,
          clientId: id,
          method,
          secret,
        }),
      )
      if (!isCurrent(targetServerId)) return
      clientSecret = ''
      toast('事前登録 OAuth クライアントを保存しました', { variant: 'success' })
      await startOAuth(targetServerId, issuer)
    } catch (error) {
      if (!isCurrent(targetServerId)) return
      startError = mcpFailureMessage(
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
    const targetServerId = activeServer.serverId
    const issuer = initIssuer.trim()
    const registrationEndpoint = initRegEndpoint.trim()
    const secret = initSecret
    savingInitialToken = true
    try {
      const saved = await answerWithin(
        saveMcpInitialToken({
          serverId: targetServerId,
          expectedRevision: activeServer.revision,
          issuer,
          registrationEndpoint,
          secret,
        }),
      )
      if (!isCurrent(targetServerId)) return
      initSecret = ''
      initialTokenIdInput = saved.credentialId
      toast('初期登録トークンを保存しました', { variant: 'success' })
      await startOAuth(targetServerId, issuer)
    } catch (error) {
      if (!isCurrent(targetServerId)) return
      startError = mcpFailureMessage(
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

  async function connectWithoutOAuth(mode: 'public' | 'bearer'): Promise<void> {
    if (!activeServer || savingBearer || starting || syncing) return
    const binding = { serverId: activeServer.serverId, expectedRevision: activeServer.revision }
    const targetServerId = activeServer.serverId
    const targetRequestId = requestId
    const secret = bearerSecret
    savingBearer = true
    try {
      let saved: { credentialId: string }
      try {
        saved =
          mode === 'public'
            ? await answerWithin(connectPublicMcpServer(binding))
            : await answerWithin(saveMcpBearer({ ...binding, secret }))
      } catch (error) {
        if (!isCurrent(targetServerId)) return
        startError = mcpFailureMessage(
          {
            refused: '接続設定を保存できませんでした',
            unknown: '接続設定を保存できたか分かりません',
          },
          error,
        )
        return
      }
      if (!isCurrent(targetServerId)) return
      bearerSecret = ''
      if (targetRequestId) {
        selectedAttachId = saved.credentialId
        try {
          // Bind the new credential to the chat request so discovery resumes for that request.
          const attached = await answerWithin(
            attachMcpCredential({
              requestId: targetRequestId,
              credentialId: saved.credentialId,
            }),
            LONG_ANSWER_MS,
          )
          await Promise.allSettled([
            mcpCatalogReads.refresh(),
            mcpDetailReads.refresh(targetServerId),
          ])
          if (!isCurrent(targetServerId)) return
          open = false
          toast('接続設定を保存しました', { variant: 'success' })
          await onattached?.(attached.discovery)
          await onconnected?.(targetServerId)
        } catch (error) {
          await Promise.allSettled([
            mcpCatalogReads.refresh(),
            mcpDetailReads.refresh(targetServerId),
          ])
          if (!isCurrent(targetServerId)) return
          startError = mcpFailureMessage(
            {
              refused:
                '接続設定は保存されましたがチャット依頼に紐付けられませんでした（保存済み一覧から再試行できます）',
              unknown: '接続設定は保存されましたがチャット依頼に紐付けられたか分かりません',
            },
            error,
          )
        }
        return
      }
      await finalizeServerSync(targetServerId, { credentialId: saved.credentialId })
    } finally {
      savingBearer = false
    }
  }

  async function attachExisting(credentialId: string): Promise<void> {
    if (!requestId || !activeServer || attaching) return
    const targetServerId = activeServer.serverId
    const targetRequestId = requestId
    attaching = true
    try {
      const attached = await answerWithin(
        attachMcpCredential({
          requestId: targetRequestId,
          credentialId,
        }),
        LONG_ANSWER_MS,
      )
      await Promise.allSettled([mcpCatalogReads.refresh(), mcpDetailReads.refresh(targetServerId)])
      if (!isCurrent(targetServerId)) return
      open = false
      toastAttached()
      await onattached?.(attached.discovery)
      await onconnected?.(targetServerId)
    } catch (error) {
      if (!isCurrent(targetServerId)) return
      startError = mcpFailureMessage(ATTACH_FAILURE, error)
    } finally {
      attaching = false
    }
  }
</script>

<Dialog.Content
  closedby={syncing ? 'none' : 'any'}
  class="p-4 sm:p-6 {activeServer ? 'w-2xl' : ''}"
>
  <Dialog.Header class="shrink-0">
    <div class="flex items-start gap-3">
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
        <Dialog.Description
          class={activeServer ? 'mono-xs line-clamp-2 break-all' : undefined}
          title={activeServer?.endpoint}
        >
          {activeServer
            ? activeServer.endpoint
            : '公開 HTTPS の MCP サーバーを登録し、利用できる接続方法を確認します。'}
        </Dialog.Description>
      </div>
    </div>
  </Dialog.Header>

  <div class="@container relative shrink-0 space-y-4">
    {#if startError}
      {#key startError}
        <div {@attach (element) => element.scrollIntoView({ block: 'nearest' })}>
          <Callout.Root role="alert" variant={startError.tone ?? 'destructive'}>
            <Callout.Title>{startError.title}</Callout.Title>
            <Callout.Description>{startError.description}</Callout.Description>
          </Callout.Root>
        </div>
      {/key}
      {#if syncRetryNeeded && activeServer && !requestId}
        <div>
          <Button
            type="button"
            disabled={syncing}
            onclick={() =>
              activeServer &&
              void finalizeServerSync(activeServer.serverId, {
                credentialId: syncRetryCredentialId,
                transactionId: syncRetryTransactionId,
              })
            }
          >
            {syncing ? '同期中…' : 'ツールを再同期'}
          </Button>
        </div>
      {/if}
    {/if}

    {#if !activeServer}
      <form class="flex flex-col gap-3" onsubmit={(event) => void submitNewServer(event)}>
        <McpServerFields bind:name={newName} bind:endpoint={newEndpoint} readonly={creating} />
        <Dialog.Footer>
          <Button type="button" variant="ghost" disabled={creating} onclick={() => (open = false)}>
            キャンセル
          </Button>
          <Button
            type="submit"
            disabled={creating || newName.trim().length === 0 || newEndpoint.trim().length === 0}
          >
            {creating ? '登録中…' : '次へ'}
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
          ツールの確認が終わると、稼働中のすべてのエージェントが使えるようになります。
        </p>
      </div>
    {:else if clientMetadata === null}
      <Callout.Root variant="destructive">
        <Callout.Title>OAuth 接続は現在利用できません</Callout.Title>
        <Callout.Description>
          この環境では接続先の公開 HTTPS URL が設定されていないため、Web UI からの OAuth
          接続を開始できません。固定の Bearer トークンを利用してください。
        </Callout.Description>
      </Callout.Root>
    {:else if starting && !pending}
      <div class="flex items-center gap-3 rounded-lg border bg-muted/40 p-5">
        <Spinner label="認可リクエストを準備しています…" />
        <div class="flex flex-col gap-0.5 text-sm">
          <span class="font-semibold">OAuth 認可を準備しています…</span>
          <span class="text-xs text-muted-foreground">サーバーの認証方式を確認しています。</span>
        </div>
      </div>
    {:else if setup?.setup === 'client'}
      <Callout.Root>
        <Callout.Title>OAuth クライアントの事前登録が必要です</Callout.Title>
        <Callout.Description>
          {#if github}
            GitHub の個人用アクセストークン（PAT）を「固定 Bearer トークン」に入力するか、GitHub で
            OAuth App を作成してください。
          {/if}
          OAuth を使う場合は、次のコールバック URL
          を登録し、発行されたクライアント情報を入力してください。
          <code class="mono-xs block break-all select-all">
            {clientMetadata.redirect_uris[0]}
          </code>
        </Callout.Description>
      </Callout.Root>
    {:else if setup?.setup === 'issuer'}
      <p class="text-sm font-semibold">認可サーバーを選択してください</p>
      {#each setup.issuers as issuer (issuer)}
        <Button
          type="button"
          variant="secondary"
          class="break-all"
          disabled={savingBearer}
          onclick={() => {
            issuerInput = issuer
            if (activeServer) void startOAuth(activeServer.serverId)
          }}
        >
          {issuer}
        </Button>
      {/each}
    {:else if pending}
      <div class="flex flex-col gap-3 text-sm">
        <p role="status" class="text-muted-foreground">連携先での認可を待っています。</p>
        <div class="flex flex-wrap items-center gap-2 pt-1">
          <Button
            type="button"
            variant="secondary"
            onclick={() => pending && launchMcpAuthorization(pending.authorizationUrl)}
          >
            連携先をもう一度開く
          </Button>
          {#if !requestId}
            <Button
              type="button"
              variant="secondary"
              disabled={syncing}
              onclick={() =>
                activeServer &&
                void finalizeServerSync(activeServer.serverId, {
                  transactionId: pending?.transactionId,
                })
              }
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
      {#if
        setup?.setup === 'public' ||
        (setup?.setup === 'issuer' && setup.publicAvailable) ||
        clientMetadata === null
      }
        <Button
          type="button"
          disabled={savingBearer}
          onclick={() => void connectWithoutOAuth('public')}
        >
          認証なしで接続
        </Button>
      {/if}
      <Accordion.Item
        open={setup?.setup === 'client' || !!startError || clientMetadata === null}
        class="@container rounded-lg border px-3.5 py-1 text-sm open:pb-3.5"
      >
        <Accordion.Trigger class="cursor-pointer select-none">高度な認証設定</Accordion.Trigger>
        <div class="mt-3 flex flex-col gap-3">
          {#if github}
            {@render bearerForm()}
          {/if}
          {#if clientMetadata !== null}
            <Accordion.Item name={authGroup} class="border-t border-b-0 pt-1">
              <Accordion.Trigger class="cursor-pointer">
                認可の範囲や認可サーバーを指定
              </Accordion.Trigger>
              <form
                class="mt-3 flex flex-col gap-3"
                onsubmit={(event) => {
                  event.preventDefault()
                  if (activeServer) void startOAuth(activeServer.serverId)
                }}
              >
                <div class="grid grid-cols-1 gap-3 @lg:grid-cols-2">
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
                  <UrlField
                    label="認可サーバーの URL（Issuer）"
                    name="oauthIssuer"
                    placeholder="https://auth.example.com"
                    bind:value={issuerInput}
                    readonly={starting}
                  />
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
            </Accordion.Item>
            <Accordion.Item
              name={authGroup}
              open={setup?.setup === 'client'}
              class="border-t border-b-0 pt-1"
            >
              <Accordion.Trigger class="cursor-pointer">
                事前登録 OAuth クライアントを保存
              </Accordion.Trigger>
              <form
                class="mt-3 flex flex-col gap-3"
                onsubmit={(event) => void submitPreregisteredClient(event)}
              >
                <div class="grid grid-cols-1 gap-3 @lg:grid-cols-2">
                  <UrlField
                    label="認可サーバーの URL（Issuer）"
                    name="clientIssuer"
                    placeholder="https://auth.example.com"
                    required
                    bind:value={clientIssuer}
                    readonly={savingClient}
                  />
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
                      <Select.Item value="none">なし（公開クライアント）</Select.Item>
                      <Select.Item value="client_secret_basic">Basic 認証</Select.Item>
                      <Select.Item value="client_secret_post">リクエスト本文で送信</Select.Item>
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
            </Accordion.Item>
            <Accordion.Item name={authGroup} class="border-t border-b-0 pt-1">
              <Accordion.Trigger class="cursor-pointer">
                DCR 初期登録トークンを保存
              </Accordion.Trigger>
              <form
                class="mt-3 flex flex-col gap-3"
                onsubmit={(event) => void submitInitialToken(event)}
              >
                <div class="grid grid-cols-1 gap-3 @lg:grid-cols-2">
                  <UrlField
                    label="認可サーバーの URL（Issuer）"
                    name="initIssuer"
                    placeholder="https://auth.example.com"
                    required
                    bind:value={initIssuer}
                    readonly={savingInitialToken}
                  />
                  <UrlField
                    label="登録エンドポイント"
                    name="initRegEndpoint"
                    placeholder="https://auth.example.com/register"
                    required
                    bind:value={initRegEndpoint}
                    readonly={savingInitialToken}
                  />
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
            </Accordion.Item>
          {/if}

          {#snippet bearerForm()}
            <form
              class="flex flex-col gap-3 border-t pt-3 @lg:flex-row @lg:items-end"
              onsubmit={(event) => {
                event.preventDefault()
                void connectWithoutOAuth('bearer')
              }}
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
                disabled={starting || savingBearer || bearerSecret.trim().length === 0}
              >
                {savingBearer
                  ? '登録中…'
                  : requestId
                    ? 'Bearer を登録して再開'
                    : 'Bearer を登録して同期'}
              </Button>
            </form>
          {/snippet}
          {#if !github}
            {@render bearerForm()}
          {/if}
        </div>
      </Accordion.Item>
    {/if}

    {#if activeServer && requestId && !syncing}
      <McpCredentialPicker
        {credentials}
        preferred={selectedAttachId}
        {attaching}
        onattach={attachExisting}
      />
    {/if}
  </div>
  <Toaster />
</Dialog.Content>
