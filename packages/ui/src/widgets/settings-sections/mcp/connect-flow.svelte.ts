import {
  MCP_CALLBACK_OUTCOME_WORDS,
  MCP_SYNC_OUTCOME_WORDS,
  type McpClientDocument,
  type McpDiscoveryOutcome,
  type McpOAuthBroadcast,
  type McpOAuthStart,
  type McpServer,
  type McpServerCredential,
  type McpSetup,
} from '#shared/lib/mcp.js'
import { toast } from '#shared/ui/toast/index.js'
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
import { mcpFailureMessage, toastMcpFailure } from '../model/feedback.js'
import { mcpCatalogReads, mcpDetailReads } from '../model/settings-reads.js'
import { launchMcpAuthorization } from './mcp-authorization.js'

const syncFailure = {
  title: '認証後のツール同期を完了できませんでした',
  description: MCP_SYNC_OUTCOME_WORDS.failed,
}

export interface McpConnectFlowInput {
  open(): boolean
  setOpen(open: boolean): void
  server(): McpServer | undefined
  clientMetadata(): McpClientDocument | null
  credentials(): readonly McpServerCredential[]
  requestId(): string | undefined
  onconnected(): ((serverId: string) => Promise<void> | void) | undefined
  onattached(): ((outcome: McpDiscoveryOutcome) => Promise<void> | void) | undefined
  onclose(): (() => void) | undefined
}

export class McpConnectFlowModel {
  readonly input: McpConnectFlowInput

  activeServer = $state<McpServer | undefined>()
  newName = $state('')
  newEndpoint = $state('')
  creating = $state(false)

  starting = $state(false)
  canceling = $state(false)
  syncing = $state(false)
  syncRetryNeeded = $state(false)
  syncRetryCredentialId = $state<string | undefined>()
  syncRetryTransactionId = $state<string | undefined>()
  startError = $state.raw<{
    title: string
    description: string
    tone?: 'live' | 'neutral' | 'destructive'
  }>()
  pending = $state<McpOAuthStart | undefined>()
  setup = $state.raw<McpSetup>()
  scopeInput = $state('')
  issuerInput = $state('')
  initialTokenIdInput = $state('')

  clientIssuer = $state('')
  clientId = $state('')
  clientMethod = $state<'none' | 'client_secret_basic' | 'client_secret_post'>('none')
  clientSecret = $state('')
  savingClient = $state(false)

  initIssuer = $state('')
  initRegEndpoint = $state('')
  initSecret = $state('')
  savingInitialToken = $state(false)

  bearerSecret = $state('')
  savingBearer = $state(false)

  selectedAttachId = $state('')
  attaching = $state(false)

  ended = false
  oauthAttempt = 0

  constructor(input: McpConnectFlowInput) {
    this.input = input
    this.activeServer = input.server()
    this.starting = input.open() && input.server() !== undefined && input.clientMetadata() !== null
  }

  get github(): boolean {
    return this.activeServer?.endpoint === 'https://api.githubcopilot.com/mcp/'
  }

  get activeCredentials(): McpServerCredential[] {
    return this.input.credentials().filter((item) => item.status === 'active')
  }

  get attachCredentialId(): string {
    return this.selectedAttachId &&
      this.activeCredentials.some((item) => item.credentialId === this.selectedAttachId)
      ? this.selectedAttachId
      : (this.activeCredentials[0]?.credentialId ?? '')
  }

  resetSecrets(): void {
    this.clientSecret = ''
    this.initSecret = ''
    this.bearerSecret = ''
  }

  isCurrent(expectedServerId?: string, attempt?: number): boolean {
    if (this.ended || !this.input.open()) return false
    if (attempt !== undefined && attempt !== this.oauthAttempt) return false
    return expectedServerId === undefined || this.activeServer?.serverId === expectedServerId
  }

  async cancelAuthorization(started: McpOAuthStart) {
    try {
      return await cancelMcpOAuth({
        authorizationUrl: started.authorizationUrl,
        issuer: started.consent.issuer,
      })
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

  async startOAuth(targetServerId: string, issuer?: string): Promise<void> {
    if (!this.activeServer || this.starting || !this.isCurrent(targetServerId)) return
    const previousPending = this.pending
    this.setup = undefined
    this.pending = undefined
    this.starting = true
    this.startError = undefined
    this.syncRetryNeeded = false
    this.syncRetryCredentialId = undefined
    this.syncRetryTransactionId = undefined
    await this.authorize(this.activeServer, issuer, previousPending)
  }

  async authorize(
    { serverId: targetServerId, revision: expectedRevision }: McpServer,
    issuer?: string,
    previousPending?: McpOAuthStart,
  ): Promise<void> {
    const targetRequestId = this.input.requestId()
    this.oauthAttempt += 1
    const attempt = this.oauthAttempt
    try {
      if (previousPending) {
        await this.cancelAuthorization(previousPending)
        if (!this.isCurrent(targetServerId, attempt)) return
      }
      const started = await beginMcpOAuth({
        serverId: targetServerId,
        expectedRevision,
        issuer: (issuer ?? this.issuerInput.trim()) || undefined,
        scope: this.scopeInput.trim() || undefined,
        initialTokenId: this.initialTokenIdInput.trim() || undefined,
        requestId: targetRequestId,
      })
      if (!this.isCurrent(targetServerId, attempt)) {
        if (!('setup' in started)) await this.cancelAuthorization(started)
        return
      }
      if ('setup' in started) {
        this.setup = started
        if (started.setup === 'client') {
          this.clientIssuer = started.issuer
          this.clientMethod = started.method
          this.scopeInput = started.scope
          this.clientSecret = ''
        }
        return
      }
      this.pending = started
      launchMcpAuthorization(started.authorizationUrl)
    } catch (error) {
      if (!this.isCurrent(targetServerId, attempt)) return
      this.startError = mcpFailureMessage(
        {
          refused: 'OAuth 接続を開始できませんでした',
          unknown: 'OAuth 接続を開始できたか分かりません',
        },
        error,
      )
    } finally {
      this.starting = false
    }
  }

  async submitNewServer(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (this.creating) return
    const name = this.newName.trim()
    const endpoint = this.newEndpoint.trim()
    this.creating = true
    this.startError = undefined
    this.syncRetryNeeded = false
    this.syncRetryCredentialId = undefined
    this.syncRetryTransactionId = undefined
    try {
      const created = await addMcpServer({ name, endpoint })
      await mcpCatalogReads.refresh()
      if (this.ended || !this.input.open() || this.activeServer) return
      this.activeServer = created
      if (!this.isCurrent(created.serverId)) return
      if (this.input.clientMetadata() !== null) {
        await this.startOAuth(created.serverId)
      }
    } catch (error) {
      if (!this.isCurrent()) return
      this.startError = mcpFailureMessage(
        {
          refused: 'MCP サーバーを追加できませんでした',
          unknown: 'MCP サーバーを追加できたか分かりません',
        },
        error,
      )
    } finally {
      this.creating = false
    }
  }

  async finalizeServerSync(
    targetServerId: string,
    retryTarget?: { credentialId?: string; transactionId?: string },
  ): Promise<void> {
    if (!this.isCurrent(targetServerId)) return
    this.syncing = true
    this.syncRetryNeeded = false
    this.syncRetryCredentialId = retryTarget?.credentialId
    this.syncRetryTransactionId = retryTarget?.transactionId
    try {
      const synced = await syncMcpServer({
        serverId: targetServerId,
        ...(retryTarget?.credentialId ? { credentialId: retryTarget.credentialId } : {}),
        ...(retryTarget?.transactionId ? { transactionId: retryTarget.transactionId } : {}),
        discover: true,
        optIn: true,
      })
      await Promise.allSettled([mcpCatalogReads.refresh(), mcpDetailReads.refresh(targetServerId)])
      if (!this.isCurrent(targetServerId)) return
      this.activeServer = synced.server

      if (synced.failedAgents > 0) {
        if (synced.committedAgents === 0) {
          this.syncRetryNeeded = true
          this.startError = syncFailure
          return
        }
        this.input.setOpen(false)
        toast(
          `「${synced.server.name}」を接続しましたが、${synced.failedAgents} 件のエージェントへの同期に失敗しました`,
          { variant: 'destructive', duration: 6000 },
        )
        await this.input.onconnected()?.(targetServerId)
        return
      }

      this.syncRetryCredentialId = undefined
      this.syncRetryTransactionId = undefined
      this.input.setOpen(false)
      if (!synced.server.enabled) {
        toast(
          `「${synced.server.name}」の認証情報を保存しました（サーバーが無効のためエージェントへは未反映です）`,
          {
            description: MCP_SYNC_OUTCOME_WORDS.disabled,
            duration: 5000,
          },
        )
        await this.input.onconnected()?.(targetServerId)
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
      await this.input.onconnected()?.(targetServerId)
    } catch (error) {
      await Promise.allSettled([mcpCatalogReads.refresh(), mcpDetailReads.refresh(targetServerId)])
      if (!this.isCurrent(targetServerId)) return
      this.syncRetryNeeded = true
      this.startError = mcpFailureMessage(
        {
          refused: syncFailure.title,
          unknown: '認証後のツール同期を完了できたか分かりません',
        },
        error,
      )
    } finally {
      this.syncing = false
    }
  }

  async handleOAuthBroadcast(message: McpOAuthBroadcast): Promise<void> {
    const currentPending = this.pending
    const targetRequestId = this.input.requestId()
    if (
      !this.input.open() ||
      !currentPending ||
      message.transactionId !== currentPending.transactionId
    )
      return
    const targetServerId = currentPending.consent.serverId
    if (!this.isCurrent(targetServerId)) return
    const attempt = this.oauthAttempt

    this.pending = undefined

    if (message.outcome === 'completed') {
      await Promise.allSettled([mcpCatalogReads.refresh(), mcpDetailReads.refresh(targetServerId)])
      if (!this.isCurrent(targetServerId, attempt)) return

      if (targetRequestId) {
        this.input.setOpen(false)
        toast('OAuth 認可が完了しました', { variant: 'success', duration: 4000 })
        if (message.discovery) await this.input.onattached()?.(message.discovery)
        await this.input.onconnected()?.(targetServerId)
        return
      }

      if (message.sync === 'synced') {
        this.input.setOpen(false)
        toast('OAuth 認可とツール同期が完了しました', { variant: 'success', duration: 4000 })
        await this.input.onconnected()?.(targetServerId)
        return
      }

      if (message.sync === 'pending') {
        this.input.setOpen(false)
        toast('OAuth 認可は完了しました。エージェントへの反映待ちです', {
          description: MCP_SYNC_OUTCOME_WORDS.pending,
          duration: 5000,
        })
        await this.input.onconnected()?.(targetServerId)
        return
      }

      if (message.sync === 'disabled') {
        this.input.setOpen(false)
        toast('OAuth 認可は完了しましたが、サーバーが無効のためエージェントへは未反映です', {
          description: MCP_SYNC_OUTCOME_WORDS.disabled,
          duration: 5000,
        })
        await this.input.onconnected()?.(targetServerId)
        return
      }

      if (message.sync === 'partial') {
        this.input.setOpen(false)
        toast('OAuth 認可は完了しましたが、一部のエージェントへの同期に失敗しました', {
          description: MCP_SYNC_OUTCOME_WORDS.partial,
          variant: 'destructive',
          duration: 6000,
        })
        await this.input.onconnected()?.(targetServerId)
        return
      }

      if (message.sync === 'failed') {
        this.syncRetryNeeded = true
        this.syncRetryCredentialId = undefined
        this.syncRetryTransactionId = message.transactionId
        this.startError = syncFailure
        await this.input.onconnected()?.(targetServerId)
        return
      }

      await this.finalizeServerSync(targetServerId, { transactionId: message.transactionId })
      return
    }

    this.startError = MCP_CALLBACK_OUTCOME_WORDS[message.outcome]
  }

  async cancelCurrentFlow(): Promise<void> {
    if (this.canceling || this.syncing) return
    if (!this.pending) {
      this.input.setOpen(false)
      return
    }
    const targetServerId = this.pending.consent.serverId
    this.canceling = true
    const currentPending = this.pending
    this.pending = undefined
    try {
      const cancelled = await this.cancelAuthorization(currentPending)
      if (!cancelled || !this.isCurrent(targetServerId)) return
      toast(
        cancelled.status === 'denied'
          ? 'OAuth 認可をキャンセルしました'
          : 'OAuth 認可ダイアログを閉じました',
      )
    } finally {
      if (!this.ended) {
        this.canceling = false
        this.input.setOpen(false)
      }
    }
  }

  async submitPreregisteredClient(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!this.activeServer || this.savingClient) return
    const targetServerId = this.activeServer.serverId
    const issuer = this.clientIssuer.trim()
    const id = this.clientId.trim()
    const method = this.clientMethod
    const secret = method === 'none' ? undefined : this.clientSecret
    this.savingClient = true
    try {
      await configureMcpClient({
        serverId: targetServerId,
        expectedRevision: this.activeServer.revision,
        issuer,
        clientId: id,
        method,
        secret,
      })
      if (!this.isCurrent(targetServerId)) return
      this.clientSecret = ''
      toast('事前登録 OAuth クライアントを保存しました', { variant: 'success', duration: 4000 })
      await this.startOAuth(targetServerId, issuer)
    } catch (error) {
      if (!this.isCurrent(targetServerId)) return
      toastMcpFailure(
        {
          refused: '事前登録クライアントを保存できませんでした',
          unknown: '事前登録クライアントを保存できたか分かりません',
        },
        error,
      )
    } finally {
      this.savingClient = false
    }
  }

  async submitInitialToken(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!this.activeServer || this.savingInitialToken) return
    const targetServerId = this.activeServer.serverId
    const issuer = this.initIssuer.trim()
    const registrationEndpoint = this.initRegEndpoint.trim()
    const secret = this.initSecret
    this.savingInitialToken = true
    try {
      const saved = await saveMcpInitialToken({
        serverId: targetServerId,
        expectedRevision: this.activeServer.revision,
        issuer,
        registrationEndpoint,
        secret,
      })
      if (!this.isCurrent(targetServerId)) return
      this.initSecret = ''
      this.initialTokenIdInput = saved.credentialId
      toast('初期登録トークンを保存しました', { variant: 'success', duration: 4000 })
      await this.startOAuth(targetServerId, issuer)
    } catch (error) {
      if (!this.isCurrent(targetServerId)) return
      toastMcpFailure(
        {
          refused: '初期登録トークンを保存できませんでした',
          unknown: '初期登録トークンを保存できたか分かりません',
        },
        error,
      )
    } finally {
      this.savingInitialToken = false
    }
  }

  async connectWithoutOAuth(mode: 'public' | 'bearer'): Promise<void> {
    if (!this.activeServer || this.savingBearer || this.starting || this.syncing) return
    const binding = {
      serverId: this.activeServer.serverId,
      expectedRevision: this.activeServer.revision,
    }
    const targetServerId = this.activeServer.serverId
    const targetRequestId = this.input.requestId()
    const secret = this.bearerSecret
    this.savingBearer = true
    try {
      let saved: { credentialId: string }
      try {
        saved =
          mode === 'public'
            ? await connectPublicMcpServer(binding)
            : await saveMcpBearer({ ...binding, secret })
      } catch (error) {
        if (!this.isCurrent(targetServerId)) return
        toastMcpFailure(
          {
            refused: '接続設定を保存できませんでした',
            unknown: '接続設定を保存できたか分かりません',
          },
          error,
        )
        return
      }
      if (!this.isCurrent(targetServerId)) return
      this.bearerSecret = ''
      if (targetRequestId) {
        this.selectedAttachId = saved.credentialId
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
          if (!this.isCurrent(targetServerId)) return
          this.input.setOpen(false)
          toast('接続設定を保存しました', { variant: 'success', duration: 4000 })
          await this.input.onattached()?.(attached.discovery)
          await this.input.onconnected()?.(targetServerId)
        } catch (error) {
          await Promise.allSettled([
            mcpCatalogReads.refresh(),
            mcpDetailReads.refresh(targetServerId),
          ])
          if (!this.isCurrent(targetServerId)) return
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
      await this.finalizeServerSync(targetServerId, { credentialId: saved.credentialId })
    } finally {
      this.savingBearer = false
    }
  }

  async attachExisting(): Promise<void> {
    const targetRequestId = this.input.requestId()
    if (!targetRequestId || !this.attachCredentialId || !this.activeServer || this.attaching) return
    const targetServerId = this.activeServer.serverId
    const targetCredentialId = this.attachCredentialId
    this.attaching = true
    try {
      const attached = await attachMcpCredential({
        requestId: targetRequestId,
        credentialId: targetCredentialId,
      })
      await Promise.allSettled([mcpCatalogReads.refresh(), mcpDetailReads.refresh(targetServerId)])
      if (!this.isCurrent(targetServerId)) return
      this.input.setOpen(false)
      toast('認証情報をチャット依頼に紐付けました', { variant: 'success', duration: 4000 })
      await this.input.onattached()?.(attached.discovery)
      await this.input.onconnected()?.(targetServerId)
    } catch (error) {
      if (!this.isCurrent(targetServerId)) return
      toastMcpFailure(
        {
          refused: '既存の認証情報を紐付けられませんでした',
          unknown: '既存の認証情報を紐付けられたか分かりません',
        },
        error,
      )
    } finally {
      this.attaching = false
    }
  }
}
