<script lang="ts">
  import githubIcon from '@lobehub/icons-static-svg/icons/github.svg'
  import { on } from 'svelte/events'
  import * as v from 'valibot'
  import { reasonOf } from '#shared/api/failure.js'
  import { watch } from '#shared/lib/effects/index.js'
  import {
    MCP_CALLBACK_OUTCOME_WORDS,
    MCP_CREDENTIAL_KIND_WORDS,
    MCP_OAUTH_BROADCAST_CHANNEL,
    MCP_PRESETS,
    findMcpPreset,
    MCP_SYNC_OUTCOME_WORDS,
    McpOAuthBroadcastSchema,
    mcpFailureWords,
    type McpClientDocument,
    type McpDiscoveryOutcome,
    type McpOAuthBroadcast,
    type McpOAuthStart,
    type McpServer,
    type McpServerCredential,
    type McpSetup,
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
    connectPublicMcpServer,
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

  const authGroup = $props.id()

  let activeServer: McpServer | undefined = $state()
  let newName = $state('')
  let newEndpoint = $state('')
  let creating = $state(false)

  let starting = $state(false)
  let canceling = $state(false)
  let syncing = $state(false)
  let waitingForCallback = $state(false)
  let syncRetryNeeded = $state(false)
  let syncRetryCredentialId: string | undefined = $state()
  let syncRetryTransactionId: string | undefined = $state()
  let startError: string | undefined = $state()
  let pending: McpOAuthStart | undefined = $state()
  let setup = $state.raw<McpSetup>()
  const presetIcons = { github: githubIcon }
  const github = $derived(activeServer && findMcpPreset(activeServer.endpoint)?.id === 'github')
  const matchedPreset = $derived(findMcpPreset(newEndpoint.trim()))
  const displayName = $derived(newName.trim() || matchedPreset?.name || '')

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
  let oauthAttempt = 0
  let wasOpen = false

  const activeCredentials = $derived(credentials.filter((item) => item.status === 'active'))
  const attachCredentialId = $derived(
    selectedAttachId && activeCredentials.some((item) => item.credentialId === selectedAttachId)
      ? selectedAttachId
      : (activeCredentials[0]?.credentialId ?? ''),
  )

  function isCurrentSession(session: number, expectedServerId?: string, attempt?: number): boolean {
    if (session !== dialogSession || !open) return false
    if (attempt !== undefined && attempt !== oauthAttempt) return false
    if (expectedServerId !== undefined && activeServer?.serverId !== expectedServerId) {
      return false
    }
    return true
  }

  function resetDialogState(initialServer: McpServer | undefined): void {
    oauthAttempt += 1
    activeServer = initialServer
    setup = undefined
    newName = ''
    newEndpoint = ''
    creating = false
    starting = false
    canceling = false
    syncing = false
    waitingForCallback = false
    syncRetryNeeded = false
    syncRetryCredentialId = undefined
    syncRetryTransactionId = undefined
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
  }

  watch(
    () => open,
    (isOpen) => {
      if (isOpen && !wasOpen) {
        wasOpen = true
        dialogSession += 1
        const currentSession = dialogSession
        const initialServer = server
        const metadata = clientMetadata
        resetDialogState(initialServer)
        if (initialServer && metadata !== null) {
          void startOAuth(initialServer.serverId, currentSession)
        }
      } else if (!isOpen && wasOpen) {
        wasOpen = false
        dialogSession += 1
        oauthAttempt += 1
        const leftoverPending = pending
        if (leftoverPending) {
          pending = undefined
          waitingForCallback = false
          void cancelMcpOAuth({
            authorizationUrl: leftoverPending.authorizationUrl,
            issuer: leftoverPending.consent.issuer,
          }).catch(() => undefined)
        }
        clientSecret = ''
        initSecret = ''
        bearerSecret = ''
        onclose?.()
      }
    },
  )

  watch(
    () => open,
    (isOpen) => {
      if (!isOpen || typeof BroadcastChannel === 'undefined') return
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
        waitingForCallback = false
        startError = '認可セッションの有効期限が切れました。もう一度 OAuth 接続を開始してください。'
      }, delay)
      return () => clearTimeout(timer)
    },
  )

  async function startOAuth(
    targetServerId: string,
    session = dialogSession,
    issuerOverride?: string,
  ): Promise<void> {
    if (!activeServer || starting || !isCurrentSession(session, targetServerId)) return
    const expectedRevision = activeServer.revision
    setup = undefined
    const targetRequestId = requestId
    const previousPending = pending
    oauthAttempt += 1
    const attempt = oauthAttempt
    pending = undefined
    waitingForCallback = false
    starting = true
    startError = undefined
    syncRetryNeeded = false
    syncRetryCredentialId = undefined
    syncRetryTransactionId = undefined
    try {
      if (previousPending) {
        await cancelMcpOAuth({
          authorizationUrl: previousPending.authorizationUrl,
          issuer: previousPending.consent.issuer,
        }).catch(() => undefined)
        if (!isCurrentSession(session, targetServerId, attempt)) return
      }
      const started = await beginMcpOAuth({
        serverId: targetServerId,
        expectedRevision,
        issuer: (issuerOverride ?? issuerInput.trim()) || undefined,
        scope: scopeInput.trim() || undefined,
        initialTokenId: initialTokenIdInput.trim() || undefined,
        requestId: targetRequestId,
      })
      if (!isCurrentSession(session, targetServerId, attempt)) return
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
      waitingForCallback = false
    } catch (error) {
      if (!isCurrentSession(session, targetServerId, attempt)) return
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

  async function submitNewServer(name: string, endpoint: string): Promise<void> {
    if (creating) return
    const session = dialogSession
    creating = true
    startError = undefined
    syncRetryNeeded = false
    syncRetryCredentialId = undefined
    syncRetryTransactionId = undefined
    try {
      const created = await addMcpServer({ name, endpoint })
      await mcpCatalogReads.refresh()
      if (session !== dialogSession || !open || activeServer) return
      activeServer = created
      if (!isCurrentSession(session, created.serverId)) return
      if (clientMetadata !== null) {
        await startOAuth(created.serverId, session)
      }
    } catch (error) {
      if (!isCurrentSession(session)) return
      startError = mcpFailureWords(reasonOf(error))
      toastMcpFailure(
        {
          refused: 'MCP サーバーを追加できませんでした',
          unknown: 'MCP サーバーを追加できたか分かりません',
        },
        error,
      )
    } finally {
      if (session === dialogSession) creating = false
    }
  }

  function handleLaunchLink(event: MouseEvent): void {
    if (!pending) return
    const width = 560
    const height = 720
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2))
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2))
    const features = `popup=yes,width=${width},height=${height},left=${left},top=${top}`
    // `noopener,noreferrer` makes window.open return null even on success, so popup blocking
    // cannot be probed reliably; we keep an explicit same-flow new-tab link while waiting.
    event.preventDefault()
    window.open(pending.authorizationUrl, 'kodama_mcp_oauth', `${features},noopener,noreferrer`)
    waitingForCallback = true
  }

  async function finalizeServerSync(
    targetServerId: string,
    retryTarget?: { credentialId?: string; transactionId?: string },
    session = dialogSession,
  ): Promise<void> {
    if (!isCurrentSession(session, targetServerId)) return
    syncing = true
    syncRetryNeeded = false
    syncRetryCredentialId = retryTarget?.credentialId
    syncRetryTransactionId = retryTarget?.transactionId
    try {
      const synced = await syncMcpServer({
        serverId: targetServerId,
        ...(retryTarget?.credentialId ? { credentialId: retryTarget.credentialId } : {}),
        ...(retryTarget?.transactionId ? { transactionId: retryTarget.transactionId } : {}),
        discover: true,
        optIn: true,
      })
      await Promise.allSettled([mcpCatalogReads.refresh(), mcpDetailReads.refresh(targetServerId)])
      if (!isCurrentSession(session, targetServerId)) return
      activeServer = synced.server

      if (synced.failedAgents > 0) {
        if (synced.committedAgents === 0) {
          syncRetryNeeded = true
          startError = MCP_SYNC_OUTCOME_WORDS.failed
          toast('認証後のツール同期を完了できませんでした', {
            description: MCP_SYNC_OUTCOME_WORDS.failed,
            variant: 'destructive',
            duration: 6000,
          })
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
          { variant: 'success', duration: 4000 },
        )
      } else {
        toast(
          `「${synced.server.name}」を接続し、${synced.tools.length} 件のツールを ${synced.assignedAgents} 件のエージェントへ同期しました`,
          { variant: 'success', duration: 4000 },
        )
      }
      await onconnected?.(targetServerId)
    } catch (error) {
      await Promise.allSettled([mcpCatalogReads.refresh(), mcpDetailReads.refresh(targetServerId)])
      if (!isCurrentSession(session, targetServerId)) return
      syncRetryNeeded = true
      startError = mcpFailureWords(reasonOf(error))
      toastMcpFailure(
        {
          refused: '認証後のツール同期を完了できませんでした',
          unknown: '認証後のツール同期を完了できたか分かりません',
        },
        error,
      )
    } finally {
      if (session === dialogSession) syncing = false
    }
  }

  async function handleOAuthBroadcast(message: McpOAuthBroadcast): Promise<void> {
    const session = dialogSession
    const currentPending = pending
    const targetRequestId = requestId
    if (!open || !currentPending || message.transactionId !== currentPending.transactionId) return
    const targetServerId = currentPending.consent.serverId
    if (!isCurrentSession(session, targetServerId)) return
    const attempt = oauthAttempt

    pending = undefined
    waitingForCallback = false

    if (message.outcome === 'completed') {
      await Promise.allSettled([mcpCatalogReads.refresh(), mcpDetailReads.refresh(targetServerId)])
      if (!isCurrentSession(session, targetServerId, attempt)) return

      if (targetRequestId) {
        open = false
        toast('OAuth 認可が完了しました', { variant: 'success', duration: 4000 })
        if (message.discovery) await onattached?.(message.discovery)
        await onconnected?.(targetServerId)
        return
      }

      if (message.sync === 'synced') {
        open = false
        toast('OAuth 認可とツール同期が完了しました', { variant: 'success', duration: 4000 })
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
        startError = MCP_SYNC_OUTCOME_WORDS.failed
        toast('認証後のツール同期を完了できませんでした', {
          description: MCP_SYNC_OUTCOME_WORDS.failed,
          variant: 'destructive',
          duration: 6000,
        })
        await onconnected?.(targetServerId)
        return
      }

      await finalizeServerSync(targetServerId, { transactionId: message.transactionId }, session)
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
    const session = dialogSession
    if (!pending) {
      open = false
      return
    }
    const targetServerId = pending.consent.serverId
    canceling = true
    const currentPending = pending
    pending = undefined
    try {
      const cancelled = await cancelMcpOAuth({
        authorizationUrl: currentPending.authorizationUrl,
        issuer: currentPending.consent.issuer,
      })
      if (!isCurrentSession(session, targetServerId)) return
      open = false
      toast(
        cancelled.status === 'denied'
          ? 'OAuth 認可をキャンセルしました'
          : 'OAuth 認可ダイアログを閉じました',
      )
    } catch (error) {
      if (!isCurrentSession(session, targetServerId)) return
      toastMcpFailure(
        {
          refused: 'OAuth 認可のキャンセル記録に失敗しました',
          unknown: 'OAuth 認可をキャンセルできたか分かりません',
        },
        error,
      )
    } finally {
      if (session === dialogSession) {
        canceling = false
        open = false
      }
    }
  }

  async function submitPreregisteredClient(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!activeServer || savingClient) return
    const session = dialogSession
    const targetServerId = activeServer.serverId
    const issuer = clientIssuer.trim()
    const id = clientId.trim()
    const method = clientMethod
    const secret = method === 'none' ? undefined : clientSecret
    savingClient = true
    try {
      await configureMcpClient({
        serverId: targetServerId,
        expectedRevision: activeServer.revision,
        issuer,
        clientId: id,
        method,
        secret,
      })
      if (!isCurrentSession(session, targetServerId)) return
      clientSecret = ''
      toast('事前登録 OAuth クライアントを保存しました', { variant: 'success', duration: 4000 })
      await startOAuth(targetServerId, session, issuer)
    } catch (error) {
      if (!isCurrentSession(session, targetServerId)) return
      toastMcpFailure(
        {
          refused: '事前登録クライアントを保存できませんでした',
          unknown: '事前登録クライアントを保存できたか分かりません',
        },
        error,
      )
    } finally {
      if (session === dialogSession) savingClient = false
    }
  }

  async function submitInitialToken(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!activeServer || savingInitialToken) return
    const session = dialogSession
    const targetServerId = activeServer.serverId
    const issuer = initIssuer.trim()
    const registrationEndpoint = initRegEndpoint.trim()
    const secret = initSecret
    savingInitialToken = true
    try {
      const saved = await saveMcpInitialToken({
        serverId: targetServerId,
        expectedRevision: activeServer.revision,
        issuer,
        registrationEndpoint,
        secret,
      })
      if (!isCurrentSession(session, targetServerId)) return
      initSecret = ''
      initialTokenIdInput = saved.credentialId
      toast('初期登録トークンを保存しました', { variant: 'success', duration: 4000 })
      await startOAuth(targetServerId, session, issuer)
    } catch (error) {
      if (!isCurrentSession(session, targetServerId)) return
      toastMcpFailure(
        {
          refused: '初期登録トークンを保存できませんでした',
          unknown: '初期登録トークンを保存できたか分かりません',
        },
        error,
      )
    } finally {
      if (session === dialogSession) savingInitialToken = false
    }
  }

  async function connectWithoutOAuth(mode: 'public' | 'bearer'): Promise<void> {
    if (!activeServer || savingBearer || starting || syncing) return
    const binding = { serverId: activeServer.serverId, expectedRevision: activeServer.revision }
    const session = dialogSession
    const targetServerId = activeServer.serverId
    const targetRequestId = requestId
    const secret = bearerSecret
    savingBearer = true
    try {
      let saved: { credentialId: string }
      try {
        saved =
          mode === 'public'
            ? await connectPublicMcpServer(binding)
            : await saveMcpBearer({ ...binding, secret })
      } catch (error) {
        if (!isCurrentSession(session, targetServerId)) return
        toastMcpFailure(
          {
            refused: '接続設定を保存できませんでした',
            unknown: '接続設定を保存できたか分かりません',
          },
          error,
        )
        return
      }
      if (!isCurrentSession(session, targetServerId)) return
      bearerSecret = ''
      if (targetRequestId) {
        selectedAttachId = saved.credentialId
        try {
          // Bind the new credential to the chat request so discovery resumes for that request.
          const attached = await attachMcpCredential({
            requestId: targetRequestId,
            credentialId: saved.credentialId,
          })
          await Promise.allSettled([
            mcpCatalogReads.refresh(),
            mcpDetailReads.refresh(targetServerId),
          ])
          if (!isCurrentSession(session, targetServerId)) return
          open = false
          toast('接続設定を保存しました', { variant: 'success', duration: 4000 })
          await onattached?.(attached.discovery)
          await onconnected?.(targetServerId)
        } catch (error) {
          await Promise.allSettled([
            mcpCatalogReads.refresh(),
            mcpDetailReads.refresh(targetServerId),
          ])
          if (!isCurrentSession(session, targetServerId)) return
          toastMcpFailure(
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
      await finalizeServerSync(targetServerId, { credentialId: saved.credentialId }, session)
    } finally {
      if (session === dialogSession) savingBearer = false
    }
  }

  async function attachExisting(): Promise<void> {
    if (!requestId || !attachCredentialId || !activeServer || attaching) return
    const session = dialogSession
    const targetServerId = activeServer.serverId
    const targetRequestId = requestId
    const targetCredentialId = attachCredentialId
    attaching = true
    try {
      const attached = await attachMcpCredential({
        requestId: targetRequestId,
        credentialId: targetCredentialId,
      })
      await Promise.allSettled([mcpCatalogReads.refresh(), mcpDetailReads.refresh(targetServerId)])
      if (!isCurrentSession(session, targetServerId)) return
      open = false
      toast('認証情報をチャット依頼に紐付けました', { variant: 'success', duration: 4000 })
      await onattached?.(attached.discovery)
      await onconnected?.(targetServerId)
    } catch (error) {
      if (!isCurrentSession(session, targetServerId)) return
      toastMcpFailure(
        {
          refused: '既存の認証情報を紐付けられませんでした',
          unknown: '既存の認証情報を紐付けられたか分かりません',
        },
        error,
      )
    } finally {
      if (session === dialogSession) attaching = false
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content
    closedby={syncing ? 'none' : 'any'}
    class="max-h-[calc(100dvh-2rem)] overflow-hidden p-4 sm:p-6 {activeServer ? 'w-2xl' : ''}"
  >
    <Dialog.Header class="shrink-0">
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
              : '公開 HTTPS の MCP サーバーを登録し、利用できる接続方法を確認します。'}
          </Dialog.Description>
        </div>
      </div>
    </Dialog.Header>

    <div class="@container -m-1 min-h-0 space-y-4 overflow-y-auto overscroll-contain p-1">
      {#if startError}
        <Callout.Root variant="destructive">
          <Callout.Title>
            {syncRetryNeeded
              ? 'ツール同期を完了できませんでした'
              : '接続の準備を完了できませんでした'}
          </Callout.Title>
          <Callout.Description>{startError}</Callout.Description>
        </Callout.Root>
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
                })}
            >
              {syncing ? '同期中…' : 'ツールを再同期'}
            </Button>
          </div>
        {/if}
      {/if}

      {#if !activeServer}
        {#each MCP_PRESETS as preset (preset.id)}
          <Button
            type="button"
            variant="secondary"
            class="h-auto w-full justify-start gap-3 py-3 text-start whitespace-normal"
            disabled={creating}
            onclick={() => void submitNewServer(preset.name, preset.endpoint)}
          >
            <span
              aria-hidden="true"
              class="size-6 shrink-0 bg-current mask-contain mask-center mask-no-repeat"
              style:mask-image={`url(${presetIcons[preset.icon]})`}
            ></span>
            <span class="flex flex-col gap-0.5">
              <span>{preset.name} に接続</span>
              <span class="text-xs font-normal text-muted-foreground">{preset.description}</span>
            </span>
          </Button>
        {/each}
        <form
          class="flex flex-col gap-3 border-t pt-4"
          onsubmit={(event) => {
            event.preventDefault()
            void submitNewServer(displayName, matchedPreset?.endpoint ?? newEndpoint.trim())
          }}
        >
          <Field.Root>
            <Field.Label>表示名</Field.Label>
            <Input
              name="mcpName"
              required={!matchedPreset}
              placeholder={matchedPreset?.name ?? 'Linear'}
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
            <Button type="submit" disabled={creating || !displayName || !newEndpoint.trim()}>
              {creating
                ? '登録中…'
                : matchedPreset
                  ? `${matchedPreset.name} の接続方法を確認`
                  : '次へ（接続方法を確認）'}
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
      {:else if setup?.setup === 'client'}
        <Callout.Root>
          <Callout.Title>OAuth クライアントの事前登録が必要です</Callout.Title>
          <Callout.Description>
            {#if github}
              GitHub の個人用アクセストークン（PAT）を「固定 Bearer トークン」に入力するか、GitHub
              で OAuth App を作成してください。
            {/if}
            OAuth を使う場合は、次のコールバック URL を登録し、発行されたクライアント情報を入力してください。
            <code class="mono-xs block break-all select-all">{clientMetadata.redirect_uris[0]}</code
            >
          </Callout.Description>
        </Callout.Root>
      {:else if setup?.setup === 'issuer'}
        <p class="text-sm font-semibold">認可サーバーを選択してください</p>
        {#each setup.issuers as issuer (issuer)}
          <Button
            type="button"
            variant="secondary"
            class="h-auto break-all whitespace-normal"
            disabled={savingBearer}
            onclick={() => {
              issuerInput = issuer
              if (activeServer) void startOAuth(activeServer.serverId)
            }}>{issuer}</Button
          >
        {/each}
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

          {#if waitingForCallback}
            <p class="text-xs text-muted-foreground">
              ポップアップが開かない場合は、右側の「新しいタブで開く」から認可画面を開いてください。
            </p>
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
            {#if waitingForCallback}
              <a
                href={pending.authorizationUrl}
                target="_blank"
                rel="external noopener noreferrer"
                class={buttonVariants({ variant: 'secondary' })}
              >
                新しいタブで開く
              </a>
            {/if}
            <!-- eslint-enable svelte/no-navigation-without-resolve -->
            {#if waitingForCallback && !requestId}
              <Button
                type="button"
                variant="secondary"
                disabled={syncing}
                onclick={() =>
                  activeServer &&
                  void finalizeServerSync(activeServer.serverId, {
                    transactionId: pending?.transactionId,
                  })}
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
        {#if setup?.setup === 'public' || (setup?.setup === 'issuer' && setup.publicAvailable) || clientMetadata === null}
          <Button
            type="button"
            disabled={savingBearer}
            onclick={() => void connectWithoutOAuth('public')}>認証なしで接続</Button
          >
        {/if}
        <details
          open={setup?.setup === 'client' || !!startError || clientMetadata === null}
          class="@container rounded-lg border px-3.5 py-2.5 text-sm"
        >
          <summary class="cursor-pointer font-semibold select-none">
            高度な認証設定（Bearer トークン / 事前登録クライアント / DCR）
          </summary>
          <div class="mt-3 flex flex-col gap-3">
            {#if github}
              {@render bearerForm()}
            {/if}
            {#if clientMetadata !== null}
              <details name={authGroup} class="border-t pt-3">
                <summary class="cursor-pointer font-semibold"
                  >スコープ・Issuer を指定して再開始</summary
                >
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
              </details>
              <details name={authGroup} open={setup?.setup === 'client'} class="border-t pt-3">
                <summary class="cursor-pointer font-semibold"
                  >事前登録 OAuth クライアントを保存</summary
                >
                <form
                  class="mt-3 flex flex-col gap-3"
                  onsubmit={(event) => void submitPreregisteredClient(event)}
                >
                  <div class="grid grid-cols-1 gap-3 @lg:grid-cols-2">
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
              </details>
              <details name={authGroup} class="border-t pt-3">
                <summary class="cursor-pointer font-semibold">DCR 初期登録トークンを保存</summary>
                <form
                  class="mt-3 flex flex-col gap-3"
                  onsubmit={(event) => void submitInitialToken(event)}
                >
                  <div class="grid grid-cols-1 gap-3 @lg:grid-cols-2">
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
                    <Button
                      type="submit"
                      size="sm"
                      variant="secondary"
                      disabled={savingInitialToken}
                    >
                      {savingInitialToken ? '保存中…' : '初期トークンを保存して開始'}
                    </Button>
                  </div>
                </form>
              </details>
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
        </details>
      {/if}

      {#if activeServer && requestId && activeCredentials.length > 0 && !syncing}
        <div class="flex flex-col gap-2.5 rounded-lg border bg-muted/30 p-3.5 text-sm">
          <p class="font-semibold">既存の認証情報でツール取得を再開</p>
          <div class="flex flex-col gap-2 @lg:flex-row @lg:items-end">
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
