<script lang="ts">
  import { on } from 'svelte/events'
  import * as v from 'valibot'
  import { McpServerIcon } from '#entities/mcp/index.js'
  import { watch } from '#shared/lib/effects/index.js'
  import {
    MCP_CREDENTIAL_KIND_WORDS,
    MCP_OAUTH_BROADCAST_CHANNEL,
    McpOAuthBroadcastSchema,
    type McpClientDocument,
    type McpDiscoveryOutcome,
    type McpServer,
    type McpServerCredential,
  } from '#shared/lib/mcp.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import { Spinner } from '#shared/ui/spinner/index.js'
  import { Toaster } from '#shared/ui/toast/index.js'
  import { CREDENTIAL_STATUS_WORDS } from '../model/admin.js'
  import { McpConnectFlowModel } from './connect-flow.svelte.js'
  import { launchMcpAuthorization } from './mcp-authorization.js'
  import McpBearerForm from './McpBearerForm.svelte'
  import McpClientRegistrationForm from './McpClientRegistrationForm.svelte'
  import McpInitialTokenForm from './McpInitialTokenForm.svelte'
  import McpOAuthOptionsForm from './McpOAuthOptionsForm.svelte'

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
  const flow = new McpConnectFlowModel({
    open: () => open,
    setOpen: (value) => (open = value),
    server: () => server,
    clientMetadata: () => clientMetadata,
    credentials: () => credentials,
    requestId: () => requestId,
    onconnected: () => onconnected,
    onattached: () => onattached,
    onclose: () => onclose,
  })

  watch(
    () => open,
    (isOpen) => {
      flow.resetSecrets()
      if (!isOpen) return
      if (flow.activeServer && flow.starting) void flow.authorize(flow.activeServer)
      return () => {
        flow.ended = true
        if (flow.pending) void flow.cancelAuthorization(flow.pending)
        if (!open) onclose?.()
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
        void flow.handleOAuthBroadcast(parsed.output)
      })
      return () => {
        stop()
        channel.close()
      }
    },
  )

  watch(
    () => (open ? flow.pending : undefined),
    (currentPending) => {
      if (!currentPending) return
      const delay = Math.max(0, currentPending.expiresAt - Date.now())
      const timer = setTimeout(() => {
        if (flow.pending?.transactionId !== currentPending.transactionId) return
        flow.oauthAttempt += 1
        flow.pending = undefined
        flow.startError = {
          title: '認可セッションの有効期限が切れました',
          description: 'もう一度 OAuth 接続を開始してください。',
        }
      }, delay)
      return () => clearTimeout(timer)
    },
  )
</script>

<Dialog.Content
  closedby={flow.syncing ? 'none' : 'any'}
  class="max-h-[calc(100dvh-2rem)] overflow-hidden p-4 sm:p-6 {flow.activeServer ? 'w-2xl' : ''}"
>
  <Dialog.Header class="shrink-0">
    <div class="flex items-center gap-3">
      {#if flow.activeServer}
        <McpServerIcon
          name={flow.activeServer.name}
          endpoint={flow.activeServer.endpoint}
          iconDataUrl={flow.activeServer.iconDataUrl}
          decorative
        />
      {/if}
      <div class="flex min-w-0 flex-1 flex-col gap-1.5">
        <Dialog.Title>
          {flow.activeServer ? `${flow.activeServer.name} に接続` : 'MCP サーバーを接続'}
        </Dialog.Title>
        <Dialog.Description class={flow.activeServer ? 'mono-xs break-all' : undefined}>
          {flow.activeServer
            ? flow.activeServer.endpoint
            : '公開 HTTPS の MCP サーバーを登録し、利用できる接続方法を確認します。'}
        </Dialog.Description>
      </div>
    </div>
  </Dialog.Header>

  <div class="@container -m-1 min-h-0 space-y-4 overflow-y-auto overscroll-contain p-1">
    {#if flow.startError}
      <Callout.Root role="alert" variant={flow.startError.tone ?? 'destructive'}>
        <Callout.Title>{flow.startError.title}</Callout.Title>
        <Callout.Description>{flow.startError.description}</Callout.Description>
      </Callout.Root>
      {#if flow.syncRetryNeeded && flow.activeServer && !requestId}
        <div>
          <Button
            type="button"
            disabled={flow.syncing}
            onclick={() =>
              flow.activeServer &&
              void flow.finalizeServerSync(flow.activeServer.serverId, {
                credentialId: flow.syncRetryCredentialId,
                transactionId: flow.syncRetryTransactionId,
              })
            }
          >
            {flow.syncing ? '同期中…' : 'ツールを再同期'}
          </Button>
        </div>
      {/if}
    {/if}

    {#if !flow.activeServer}
      <form class="flex flex-col gap-3" onsubmit={(event) => void flow.submitNewServer(event)}>
        <Field.Root>
          <Field.Label>表示名</Field.Label>
          <Input
            name="mcpName"
            required
            placeholder="Linear"
            bind:value={flow.newName}
            readonly={flow.creating}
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
            bind:value={flow.newEndpoint}
            readonly={flow.creating}
          />
        </Field.Root>
        <Dialog.Footer>
          <Button
            type="button"
            variant="ghost"
            disabled={flow.creating}
            onclick={() => (open = false)}
          >
            キャンセル
          </Button>
          <Button
            type="submit"
            disabled={
              flow.creating ||
              flow.newName.trim().length === 0 ||
              flow.newEndpoint.trim().length === 0
            }
          >
            {flow.creating ? '登録中…' : '次へ（接続方法を確認）'}
          </Button>
        </Dialog.Footer>
      </form>
    {:else if flow.syncing}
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
        <Callout.Title>OAuth 接続は現在利用できません</Callout.Title>
        <Callout.Description>
          この環境では接続先の公開 HTTPS URL が設定されていないため、Web UI からの OAuth
          接続を開始できません。固定の Bearer トークンを利用してください。
        </Callout.Description>
      </Callout.Root>
    {:else if flow.starting && !flow.pending}
      <div class="flex items-center gap-3 rounded-lg border bg-muted/40 p-5">
        <Spinner label="認可リクエストを準備しています…" />
        <div class="flex flex-col gap-0.5 text-sm">
          <span class="font-semibold">OAuth 認可を準備しています…</span>
          <span class="text-xs text-muted-foreground">サーバーの認証方式を確認しています。</span>
        </div>
      </div>
    {:else if flow.setup?.setup === 'client'}
      <Callout.Root>
        <Callout.Title>OAuth クライアントの事前登録が必要です</Callout.Title>
        <Callout.Description>
          {#if flow.github}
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
    {:else if flow.setup?.setup === 'issuer'}
      <p class="text-sm font-semibold">認可サーバーを選択してください</p>
      {#each flow.setup.issuers as issuer (issuer)}
        <Button
          type="button"
          variant="secondary"
          class="h-auto break-all whitespace-normal"
          disabled={flow.savingBearer}
          onclick={() => {
            flow.issuerInput = issuer
            if (flow.activeServer) void flow.startOAuth(flow.activeServer.serverId)
          }}
        >
          {issuer}
        </Button>
      {/each}
    {:else if flow.pending}
      <div class="flex flex-col gap-3 text-sm">
        <p role="status" class="text-muted-foreground">連携先での認可を待っています。</p>
        <div class="flex flex-wrap items-center gap-2 pt-1">
          <Button
            type="button"
            variant="secondary"
            onclick={() => flow.pending && launchMcpAuthorization(flow.pending.authorizationUrl)}
          >
            連携先をもう一度開く
          </Button>
          {#if !requestId}
            <Button
              type="button"
              variant="secondary"
              disabled={flow.syncing}
              onclick={() =>
                flow.activeServer &&
                void flow.finalizeServerSync(flow.activeServer.serverId, {
                  transactionId: flow.pending?.transactionId,
                })
              }
            >
              状態を更新して同期
            </Button>
          {/if}
          <Button
            type="button"
            variant="ghost"
            disabled={flow.canceling}
            onclick={() => void flow.cancelCurrentFlow()}
          >
            {flow.canceling ? 'キャンセル中…' : 'キャンセル'}
          </Button>
        </div>
      </div>
    {/if}

    {#if flow.activeServer && !flow.syncing}
      {#if
        flow.setup?.setup === 'public' ||
        (flow.setup?.setup === 'issuer' && flow.setup.publicAvailable) ||
        clientMetadata === null
      }
        <Button
          type="button"
          disabled={flow.savingBearer}
          onclick={() => void flow.connectWithoutOAuth('public')}
        >
          認証なしで接続
        </Button>
      {/if}
      <details
        open={flow.setup?.setup === 'client' || !!flow.startError || clientMetadata === null}
        class="@container rounded-lg border px-3.5 py-2.5 text-sm"
      >
        <summary class="cursor-pointer font-semibold select-none">
          高度な認証設定（Bearer トークン / 事前登録クライアント / DCR）
        </summary>
        <div class="mt-3 flex flex-col gap-3">
          {#if flow.github}
            {@render bearerForm()}
          {/if}
          {#if clientMetadata !== null}
            <details name={authGroup} class="border-t pt-3">
              <summary class="cursor-pointer font-semibold">
                スコープ・Issuer を指定して再開始
              </summary>
              <McpOAuthOptionsForm
                bind:scopeInput={flow.scopeInput}
                bind:issuerInput={flow.issuerInput}
                bind:initialTokenIdInput={flow.initialTokenIdInput}
                starting={flow.starting}
                onstart={() =>
                  flow.activeServer && void flow.startOAuth(flow.activeServer.serverId)
                }
              />
            </details>
            <details name={authGroup} open={flow.setup?.setup === 'client'} class="border-t pt-3">
              <summary class="cursor-pointer font-semibold">
                事前登録 OAuth クライアントを保存
              </summary>
              <McpClientRegistrationForm
                bind:clientIssuer={flow.clientIssuer}
                bind:clientId={flow.clientId}
                bind:clientMethod={flow.clientMethod}
                bind:clientSecret={flow.clientSecret}
                saving={flow.savingClient}
                onsubmit={(event) => void flow.submitPreregisteredClient(event)}
              />
            </details>
            <details name={authGroup} class="border-t pt-3">
              <summary class="cursor-pointer font-semibold">DCR 初期登録トークンを保存</summary>
              <McpInitialTokenForm
                bind:initIssuer={flow.initIssuer}
                bind:initRegEndpoint={flow.initRegEndpoint}
                bind:initSecret={flow.initSecret}
                saving={flow.savingInitialToken}
                onsubmit={(event) => void flow.submitInitialToken(event)}
              />
            </details>
          {/if}

          {#snippet bearerForm()}
            <McpBearerForm
              bind:bearerSecret={flow.bearerSecret}
              starting={flow.starting}
              saving={flow.savingBearer}
              {requestId}
              onconnect={() => void flow.connectWithoutOAuth('bearer')}
            />
          {/snippet}
          {#if !flow.github}
            {@render bearerForm()}
          {/if}
        </div>
      </details>
    {/if}

    {#if flow.activeServer && requestId && flow.activeCredentials.length > 0 && !flow.syncing}
      <div class="flex flex-col gap-2.5 rounded-lg border bg-muted/30 p-3.5 text-sm">
        <p class="font-semibold">既存の認証情報でツール取得を再開</p>
        <div class="flex flex-col gap-2 @lg:flex-row @lg:items-end">
          <Field.Root class="flex-1">
            <Field.Label>使用する認証情報</Field.Label>
            <Select.Root bind:value={flow.selectedAttachId} disabled={flow.attaching}>
              {#each flow.activeCredentials as item, index (item.credentialId)}
                <Select.Item value={item.credentialId}>
                  {MCP_CREDENTIAL_KIND_WORDS[item.kind]}{flow.activeCredentials.length > 1
                    ? ` ${index + 1}`
                    : ''}・{CREDENTIAL_STATUS_WORDS[item.status]}
                </Select.Item>
              {/each}
            </Select.Root>
          </Field.Root>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={flow.attaching || !flow.attachCredentialId}
            onclick={() => void flow.attachExisting()}
          >
            {flow.attaching ? '再開中…' : 'この認証情報で再開'}
          </Button>
        </div>
      </div>
    {/if}
  </div>
  <Toaster />
</Dialog.Content>
