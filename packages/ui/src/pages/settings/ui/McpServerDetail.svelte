<script lang="ts">
  import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw'
  import { watch } from '#shared/lib/effects/index.js'
  import {
    MCP_AUTH_STATE_WORDS,
    MCP_CREDENTIAL_KIND_WORDS,
    type McpServerCredential,
  } from '#shared/lib/mcp.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Card from '#shared/ui/card/index.js'
  import { Checkbox } from '#shared/ui/checkbox/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { Switch } from '#shared/ui/switch/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import {
    deleteMcpServer,
    disconnectMcpCredential,
    mcpCatalog,
    mcpServerDetail,
    syncMcpServer,
    updateMcpServer,
  } from '../api/settings.remote.js'
  import { CREDENTIAL_STATUS_WORDS, formatTime } from '../model/admin.js'
  import { toastMcpFailure } from '../model/feedback.js'
  import { mcpCatalogReads, mcpDetailReads } from '../model/settings-reads.js'
  import McpConnectDialog from './McpConnectDialog.svelte'
  import McpServerIcon from './McpServerIcon.svelte'
  import ReadFailed from './ReadFailed.svelte'

  let {
    serverId,
    onchanged,
    ondeleted,
  }: {
    serverId: string
    ondeleted: () => void
    onchanged: () => Promise<void> | void
  } = $props()

  const detail = $derived(mcpServerDetail(serverId))
  const catalog = mcpCatalog()

  let editName = $state('')
  let editEndpoint = $state('')
  let selectedToolIds: string[] = $state([])
  let allowWrite = $state(false)
  let syncedSignature = ''

  let connectOpen = $state(false)
  let toggling = $state(false)
  let savingMeta = $state(false)
  let removing = $state(false)
  let confirmMove = $state(false)
  let draftRevision = 0
  let discovering = $state(false)
  let syncingSelection = $state(false)
  let disconnectingId: string | undefined = $state()

  // Metadata and tool drafts are tracked separately so saving or toggling one never discards
  // unsaved edits in the other section.
  let loadedServerId = ''
  let baseMeta = { name: '', endpoint: '' }
  let baseTools = { ids: '', write: false }

  function sortedToolIds(ids: readonly string[]): string {
    return [...ids].sort().join(',')
  }

  watch(
    () => detail.current,
    (data) => {
      if (!data) return
      const nextToolKey = sortedToolIds(data.enabledToolIds)
      const sig = `${data.server.serverId}:${data.server.updatedAt}:${data.server.name}:${data.server.endpoint}:${nextToolKey}:${String(data.readOnly)}`
      if (sig === syncedSignature) return
      syncedSignature = sig

      if (data.server.serverId !== loadedServerId || data.server.revision !== draftRevision) {
        loadedServerId = data.server.serverId
        draftRevision = data.server.revision
        confirmMove = false
        connectOpen = false
        baseMeta = { name: data.server.name, endpoint: data.server.endpoint }
        editName = data.server.name
        editEndpoint = data.server.endpoint
        baseTools = { ids: nextToolKey, write: !data.readOnly }
        selectedToolIds = [...data.enabledToolIds]
        allowWrite = !data.readOnly
        return
      }

      const metaClean = editName === baseMeta.name && editEndpoint === baseMeta.endpoint
      baseMeta = { name: data.server.name, endpoint: data.server.endpoint }
      if (metaClean) {
        editName = data.server.name
        editEndpoint = data.server.endpoint
      }

      const toolsClean =
        sortedToolIds(selectedToolIds) === baseTools.ids && allowWrite === baseTools.write
      baseTools = { ids: nextToolKey, write: !data.readOnly }
      if (toolsClean) {
        selectedToolIds = [...data.enabledToolIds]
        allowWrite = !data.readOnly
      } else {
        const selectableIds = new Set(
          data.tools
            .filter((tool) => tool.rejection === null && tool.present)
            .map((tool) => tool.toolId),
        )
        selectedToolIds = selectedToolIds.filter((id) => selectableIds.has(id))
      }
    },
  )

  async function refreshAll(): Promise<void> {
    await Promise.all([mcpDetailReads.refresh(serverId), mcpCatalogReads.refresh()])
  }

  async function toggleEnabled(): Promise<void> {
    const server = detail.current?.server
    if (!server || toggling) return
    toggling = true
    try {
      const updated = await updateMcpServer({
        serverId,
        expectedRevision: server.revision,
        enabled: !server.enabled,
      })
      await refreshAll()
      await onchanged()
      toast(`「${updated.name}」を${updated.enabled ? '有効にしました' : '無効にしました'}`, {
        variant: 'success',
        duration: 4000,
      })
    } catch (error) {
      const outcome = toastMcpFailure(
        {
          refused: `「${server.name}」を${server.enabled ? '無効' : '有効'}にできませんでした`,
          unknown: `「${server.name}」を更新できたか分かりません`,
        },
        error,
      )
      if (outcome === 'unknown') {
        await Promise.allSettled([refreshAll(), onchanged()])
      }
    } finally {
      toggling = false
    }
  }

  async function removeServer(expectedRevision: number): Promise<void> {
    if (removing || savingMeta) return
    removing = true
    try {
      await deleteMcpServer({ serverId, expectedRevision })
      ondeleted()
    } catch (error) {
      toastMcpFailure(
        {
          refused: 'MCP サーバーを削除できませんでした',
          unknown: 'MCP サーバーを削除できたか分かりません',
        },
        error,
      )
      await Promise.allSettled([onchanged(), refreshAll()])
      return
    } finally {
      removing = false
    }
    await Promise.allSettled([onchanged()])
    toast('MCP サーバーを削除しました', { variant: 'success', duration: 4000 })
  }

  function submitMetadata(event: SubmitEvent): void {
    event.preventDefault()
    if (editEndpoint.trim() !== baseMeta.endpoint) confirmMove = true
    else void saveMetadata()
  }

  async function saveMetadata(): Promise<void> {
    if (savingMeta || removing) return
    const targetServerId = serverId
    savingMeta = true
    try {
      const updated = await updateMcpServer({
        serverId: targetServerId,
        expectedRevision: draftRevision,
        name: editName.trim(),
        endpoint: editEndpoint.trim(),
      })
      if (serverId === targetServerId) {
        baseMeta = { name: updated.name, endpoint: updated.endpoint }
        editName = updated.name
        editEndpoint = updated.endpoint
      }
      await refreshAll()
      await onchanged()
      toast('サーバー設定を更新しました', { variant: 'success', duration: 4000 })
    } catch (error) {
      const outcome = toastMcpFailure(
        {
          refused: 'サーバー設定を更新できませんでした',
          unknown: 'サーバー設定を更新できたか分かりません',
        },
        error,
      )
      if (outcome === 'unknown') {
        await Promise.allSettled([refreshAll(), onchanged()])
      }
    } finally {
      savingMeta = false
    }
  }

  async function runDiscoverAndSync(): Promise<void> {
    if (discovering || syncingSelection) return
    discovering = true
    try {
      const result = await syncMcpServer({ serverId, discover: true })
      await refreshAll()
      await onchanged()
      if (result.failedAgents > 0) {
        toast(
          result.committedAgents > 0
            ? `${result.tools.length} 件のツールを取得しましたが、一部エージェントへの同期に失敗しました（${result.committedAgents} 件成功 / ${result.failedAgents} 件失敗）`
            : `${result.tools.length} 件のツールを取得しましたが、エージェントへの同期に失敗しました`,
          { variant: 'destructive', duration: 6000 },
        )
      } else if (!result.server.enabled) {
        toast(`${result.tools.length} 件のツールを取得しました（サーバーは無効のままです）`, {
          variant: 'success',
          duration: 4000,
        })
      } else if (!result.server.syncEnabled) {
        toast(`${result.tools.length} 件のツールを取得しました（自動同期は未設定です）`, {
          variant: 'success',
          duration: 4000,
        })
      } else if (result.pendingAgents > 0) {
        toast(
          `${result.tools.length} 件のツールを取得し、${result.committedAgents} 件のエージェントへ保存しました（${result.pendingAgents} 件は反映待ち）`,
          { variant: 'success', duration: 4000 },
        )
      } else {
        toast(
          `${result.tools.length} 件のツールを取得し、${result.assignedAgents} 件のエージェントへ同期しました`,
          { variant: 'success', duration: 4000 },
        )
      }
    } catch (error) {
      toastMcpFailure(
        {
          refused: 'ツール一覧を取得できませんでした',
          unknown: 'ツール一覧を取得できたか分かりません',
        },
        error,
      )
      // Part of the fan-out may already have committed, so show the real state.
      await Promise.allSettled([refreshAll(), onchanged()])
    } finally {
      discovering = false
    }
  }

  async function submitToolSync(): Promise<void> {
    if (syncingSelection || discovering) return
    const targetServerId = serverId
    syncingSelection = true
    try {
      const result = await syncMcpServer({
        serverId: targetServerId,
        discover: false,
        toolIds: selectedToolIds,
        readOnly: !allowWrite,
      })
      if (serverId === targetServerId) {
        baseTools = { ids: sortedToolIds(result.enabledToolIds), write: !result.readOnly }
        selectedToolIds = [...result.enabledToolIds]
        allowWrite = !result.readOnly
      }
      await refreshAll()
      await onchanged()
      if (result.failedAgents > 0) {
        toast(
          result.committedAgents > 0
            ? `${result.enabledToolIds.length} 件のツール設定を一部エージェントへ反映しましたが、${result.failedAgents} 件で失敗しました`
            : 'ツール設定をエージェントへ反映できませんでした',
          { variant: 'destructive', duration: 6000 },
        )
      } else if (!result.server.enabled) {
        toast(
          `${result.enabledToolIds.length} 件のツール設定を保存しました（有効化時にエージェントへ反映されます）`,
          { variant: 'success', duration: 4000 },
        )
      } else if (result.pendingAgents > 0) {
        toast(
          `${result.enabledToolIds.length} 件のツール設定を保存しました（${result.appliedAgents} 件適用済み / ${result.pendingAgents} 件反映待ち）`,
          { variant: 'success', duration: 4000 },
        )
      } else {
        toast(
          `${result.enabledToolIds.length} 件のツール設定を ${result.assignedAgents} 件のエージェントへ反映しました`,
          { variant: 'success', duration: 4000 },
        )
      }
    } catch (error) {
      toastMcpFailure(
        {
          refused: 'ツール設定を反映できませんでした',
          unknown: 'ツール設定を反映できたか分かりません',
        },
        error,
      )
      // Part of the fan-out may already have committed, so show the real state.
      await Promise.allSettled([refreshAll(), onchanged()])
    } finally {
      syncingSelection = false
    }
  }

  async function disconnectCredential(credential: McpServerCredential): Promise<void> {
    if (disconnectingId) return
    disconnectingId = credential.credentialId
    try {
      const result = await disconnectMcpCredential({
        serverId,
        credentialId: credential.credentialId,
      })
      await refreshAll()
      await onchanged()
      toast('認証情報を切断しました', {
        description:
          result.externalRevocation === 'failed'
            ? '手元の保存情報は無効化しましたが、認可サーバー側での失効通知は失敗しました。'
            : undefined,
        variant: 'success',
        duration: 4000,
      })
    } catch (error) {
      const outcome = toastMcpFailure(
        {
          refused: '認証情報を切断できませんでした',
          unknown: '認証情報を切断できたか分かりません',
        },
        error,
      )
      if (outcome === 'unknown') {
        await Promise.allSettled([refreshAll(), onchanged()])
      }
    } finally {
      disconnectingId = undefined
    }
  }

  function toggleTool(toolId: string, checked: boolean): void {
    if (checked) {
      if (!selectedToolIds.includes(toolId)) selectedToolIds = [...selectedToolIds, toolId]
    } else {
      selectedToolIds = selectedToolIds.filter((id) => id !== toolId)
    }
  }

  function selectAllSelectable(): void {
    const tools = detail.current?.tools ?? []
    selectedToolIds = tools.filter((t) => !t.rejection && t.present).map((t) => t.toolId)
  }

  function clearSelected(): void {
    selectedToolIds = []
  }

  async function handleConnected(): Promise<void> {
    await refreshAll()
    await onchanged()
  }
</script>

<div class="flex flex-col gap-6">
  {#if detail.error}
    <ReadFailed
      title="MCP サーバー詳細を読み込めませんでした"
      error={detail.error}
      onretry={() => mcpDetailReads.refresh(serverId)}
    />
  {:else if detail.current}
    {@const data = detail.current}
    {@const server = data.server}
    {@const hasActiveCredential = data.credentials.some((c) => c.status === 'active')}
    {@const selectableTools = data.tools.filter((t) => !t.rejection && t.present)}

    <header class="flex flex-wrap items-start justify-between gap-4">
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
            <h2 class="type-xl font-semibold">{server.name}</h2>
            <Badge variant={hasActiveCredential ? 'live' : 'neutral'}>
              {hasActiveCredential ? '接続済み' : '未接続'}
            </Badge>
            <Badge variant={server.enabled ? 'live' : 'neutral'}>
              {server.enabled ? '有効' : '無効'}
            </Badge>
            {#if server.stale}
              <Badge variant="running">再取得が必要</Badge>
            {/if}
          </div>
          <p class="mono-xs break-all text-muted-foreground">{server.endpoint}</p>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <Button type="button" onclick={() => (connectOpen = true)}>
          {hasActiveCredential ? '再接続' : '接続'}
        </Button>
        <Button
          type="button"
          variant={server.enabled ? 'secondary' : 'ghost'}
          disabled={toggling}
          onclick={() => void toggleEnabled()}
        >
          {server.enabled ? 'サーバーを無効化' : 'サーバーを有効化'}
        </Button>
        <AlertDialog.Root>
          <AlertDialog.Trigger
            variant="destructive"
            disabled={removing || savingMeta || toggling || discovering || syncingSelection}
            >サーバーを削除</AlertDialog.Trigger
          >
          <AlertDialog.Content>
            <AlertDialog.Header>
              <AlertDialog.Title>「{server.name}」を削除しますか？</AlertDialog.Title>
              <AlertDialog.Description>
                {server.endpoint} の登録、保存済みの認証情報、全エージェントへのツール割り当てを削除します。元に戻せません。外部サービス側の認可は別途取り消してください。
              </AlertDialog.Description>
            </AlertDialog.Header>
            <AlertDialog.Footer>
              <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
              <AlertDialog.Action
                variant="destructive"
                onclick={() => void removeServer(server.revision)}>削除する</AlertDialog.Action
              >
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Root>
      </div>
    </header>

    <Card.Root>
      <Card.Header>
        <Card.Title>基本設定</Card.Title>
        <Card.Description>
          表示名と公開 HTTPS エンドポイントを編集します（リビジョン {server.revision}）。
        </Card.Description>
      </Card.Header>
      <Card.Content>
        <form class="flex flex-col gap-4 sm:flex-row sm:items-end" onsubmit={submitMetadata}>
          <Field.Root class="sm:w-48">
            <Field.Label>表示名</Field.Label>
            <Input
              name="editName"
              required
              maxlength={128}
              bind:value={editName}
              readonly={savingMeta}
            />
          </Field.Root>
          <Field.Root class="flex-1">
            <Field.Label>エンドポイント URL</Field.Label>
            <Input
              name="editEndpoint"
              type="url"
              required
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              bind:value={editEndpoint}
              readonly={savingMeta}
            />
          </Field.Root>
          <Button
            type="submit"
            variant="secondary"
            disabled={savingMeta || removing || !editName.trim() || !editEndpoint.trim()}
          >
            {savingMeta ? '保存中…' : '保存'}
          </Button>
        </form>
        <AlertDialog.Root bind:open={confirmMove}>
          <AlertDialog.Content>
            <AlertDialog.Header>
              <AlertDialog.Title>接続先を変更しますか？</AlertDialog.Title>
              <AlertDialog.Description>
                接続先を {editEndpoint.trim()} に変更すると、以前の認証情報とツールの割り当てが削除されます。変更後は再接続してください。
              </AlertDialog.Description>
            </AlertDialog.Header>
            <AlertDialog.Footer>
              <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
              <AlertDialog.Action variant="destructive" onclick={() => void saveMetadata()}
                >接続先を変更</AlertDialog.Action
              >
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Root>
      </Card.Content>
    </Card.Root>

    <Card.Root>
      <Card.Header>
        <Card.Title>認証状態</Card.Title>
        <Card.Description>
          暗号化して保管されている認証資格情報の状態です。接続または再接続は上の「{hasActiveCredential
            ? '再接続'
            : '接続'}」から行えます。
        </Card.Description>
      </Card.Header>
      <Card.Content>
        {#if data.credentials.length === 0}
          <p class="text-sm text-muted-foreground">
            登録済みの認証情報はありません。「接続」から接続方法を選んでください。
          </p>
        {:else}
          <Table.Root label="登録済みの MCP 認証情報" class="@max-sm:block">
            <Table.Header class="@max-sm:hidden">
              <Table.Row>
                <Table.Head>種別</Table.Head>
                <Table.Head>状態</Table.Head>
                <Table.Head>有効期限</Table.Head>
                <Table.Head class="text-end">操作</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body class="@max-sm:flex @max-sm:flex-col @max-sm:gap-3">
              {#each data.credentials as credential (credential.credentialId)}
                <Table.Row class="@max-sm:block @max-sm:rounded-xl @max-sm:border @max-sm:p-4">
                  <Table.Cell class="font-semibold @max-sm:block @max-sm:border-0 @max-sm:p-0">
                    {MCP_CREDENTIAL_KIND_WORDS[credential.kind]}
                    <span class="mono-xs ms-1 text-muted-foreground">rev {credential.revision}</span
                    >
                  </Table.Cell>
                  <Table.Cell class="@max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:pt-2">
                    <span class="hidden text-xs font-normal text-muted-foreground @max-sm:block"
                      >状態</span
                    >
                    <div class="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant={credential.status === 'active'
                          ? 'live'
                          : credential.status === 'needs_reauth'
                            ? 'destructive'
                            : 'neutral'}
                      >
                        {CREDENTIAL_STATUS_WORDS[credential.status]}
                      </Badge>
                      {#if credential.authState}
                        <span class="text-xs text-muted-foreground">
                          {MCP_AUTH_STATE_WORDS[credential.authState]}
                        </span>
                      {/if}
                    </div>
                  </Table.Cell>
                  <Table.Cell
                    class="text-xs text-muted-foreground @max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:pt-2"
                  >
                    <span class="hidden text-xs text-muted-foreground @max-sm:block">有効期限</span>
                    {#if credential.expiresAt !== null}
                      {formatTime(credential.expiresAt)}
                    {:else}
                      {credential.expiryKnown ? '期限設定あり' : '無期限 / 不明'}
                    {/if}
                  </Table.Cell>
                  <Table.Cell
                    class="text-end @max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:pt-3 @max-sm:text-start"
                  >
                    {#if credential.status !== 'revoked'}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={disconnectingId === credential.credentialId}
                        onclick={() => void disconnectCredential(credential)}
                      >
                        {disconnectingId === credential.credentialId ? '切断中…' : '切断'}
                      </Button>
                    {:else}
                      <span class="text-xs text-muted-foreground">切断済み</span>
                    {/if}
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        {/if}
      </Card.Content>
    </Card.Root>

    <Card.Root>
      <Card.Header class="flex flex-row flex-wrap items-start justify-between gap-3">
        <div class="flex flex-col gap-1">
          <Card.Title>ツール一覧と権限</Card.Title>
          <Card.Description>
            選択したツールと書き込み権限は、稼働中のすべてのエージェントへ自動的に同期されます。
          </Card.Description>
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={discovering || syncingSelection}
          onclick={() => void runDiscoverAndSync()}
        >
          <RefreshCwIcon class="size-3.5" aria-hidden="true" />
          {discovering ? '取得中…' : 'ツールとアイコンを再取得'}
        </Button>
      </Card.Header>
      <Card.Content class="flex flex-col gap-4">
        {#if server.inspectionError}
          <Callout.Root variant="destructive">
            <Callout.Title>前回の取得でエラーが発生しました</Callout.Title>
            <Callout.Description class="mono-xs">{server.inspectionError}</Callout.Description>
          </Callout.Root>
        {/if}

        {#if data.tools.length === 0}
          <p class="text-sm text-muted-foreground">
            取得済みのツール定義はありません。「ツールとアイコンを再取得」を実行して最新のツールを読み込んでください。
          </p>
        {:else}
          <label
            class="flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-sm"
          >
            <span class="flex flex-col gap-0.5">
              <span class="font-semibold">書き込み操作を許可</span>
              <span class="text-xs text-muted-foreground">
                オフの場合はすべてのエージェントで読み取り専用モードとして実行されます。
              </span>
            </span>
            <Switch
              bind:checked={allowWrite}
              disabled={syncingSelection || selectableTools.length === 0}
            />
          </label>

          <Table.Root label="検閲済みのツール一覧" class="@max-sm:block">
            <Table.Header class="@max-sm:hidden">
              <Table.Row>
                <Table.Head class="w-14">有効</Table.Head>
                <Table.Head>ツール</Table.Head>
                <Table.Head class="text-end">状態</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body class="@max-sm:flex @max-sm:flex-col @max-sm:gap-2">
              {#each data.tools as tool (tool.toolId)}
                {@const selectable = !tool.rejection && tool.present}
                {@const isChecked = selectable && selectedToolIds.includes(tool.toolId)}
                <Table.Row
                  class="@max-sm:flex @max-sm:items-center @max-sm:gap-3 @max-sm:rounded-xl @max-sm:border @max-sm:p-3"
                >
                  <Table.Cell class="@max-sm:block @max-sm:border-0 @max-sm:p-0">
                    <Checkbox
                      checked={isChecked}
                      disabled={!selectable || syncingSelection}
                      aria-label={`${tool.remoteName} を有効にする`}
                      onchange={(event) => toggleTool(tool.toolId, event.currentTarget.checked)}
                    />
                  </Table.Cell>
                  <Table.Cell
                    class="@max-sm:block @max-sm:min-w-0 @max-sm:flex-1 @max-sm:border-0 @max-sm:p-0"
                  >
                    <div class="flex flex-wrap items-baseline gap-2">
                      <span class="font-semibold">{tool.remoteName}</span>
                      {#if tool.modelName && tool.modelName !== tool.remoteName}
                        <span class="mono-xs text-muted-foreground">{tool.modelName}</span>
                      {/if}
                    </div>
                  </Table.Cell>
                  <Table.Cell class="text-end @max-sm:block @max-sm:border-0 @max-sm:p-0">
                    {#if tool.rejection}
                      <Badge variant="destructive">却下（{tool.rejection}）</Badge>
                    {:else if !tool.present}
                      <Badge variant="neutral">前回のみ</Badge>
                    {:else if isChecked}
                      <Badge variant="live">有効</Badge>
                    {:else}
                      <Badge variant="neutral">無効</Badge>
                    {/if}
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>

          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={selectableTools.length === 0 || syncingSelection}
                onclick={selectAllSelectable}
              >
                すべて選択
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={selectedToolIds.length === 0 || syncingSelection}
                onclick={clearSelected}
              >
                すべて解除
              </Button>
            </div>
            <Button
              type="button"
              disabled={syncingSelection || discovering}
              onclick={() => void submitToolSync()}
            >
              {syncingSelection ? '反映中…' : '変更を反映'}
            </Button>
          </div>
        {/if}
      </Card.Content>
    </Card.Root>

    <McpConnectDialog
      bind:open={connectOpen}
      server={data.server}
      clientMetadata={catalog.current?.clientMetadata ?? null}
      credentials={data.credentials}
      onconnected={handleConnected}
    />
  {:else}
    <p class="text-sm text-muted-foreground">MCP サーバー詳細を読み込んでいます…</p>
  {/if}
</div>
