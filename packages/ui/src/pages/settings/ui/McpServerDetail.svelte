<script lang="ts">
  import RefreshCw from '@lucide/svelte/icons/refresh-cw'
  import { watch } from '#shared/lib/effects/index.js'
  import {
    formatMcpRejection,
    mcpConnectionStatus,
    mcpFailureWords,
    MCP_AUTH_STATE_WORDS,
    MCP_CREDENTIAL_KIND_WORDS,
    type McpServerCredential,
  } from '#shared/lib/mcp.js'
  import { searchKey } from '#shared/lib/search.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Card from '#shared/ui/card/index.js'
  import { Checkbox } from '#shared/ui/checkbox/index.js'
  import { SearchInput } from '#shared/ui/search-input/index.js'
  import * as SettingsList from '#shared/ui/settings-list/index.js'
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
  import { formatTime } from '../model/admin.js'
  import { toastMcpFailure } from '../model/feedback.js'
  import { mcpCatalogReads, mcpDetailReads } from '../model/settings-reads.js'
  import CredentialStatus from './CredentialStatus.svelte'
  import McpConnectDialog from './McpConnectDialog.svelte'
  import McpServerFields from './McpServerFields.svelte'
  import McpServerIdentity from './McpServerIdentity.svelte'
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

  const TOOL_SEARCH_FROM = 10

  const detail = $derived(mcpServerDetail(serverId))
  const catalog = mcpCatalog()

  let editName = $state('')
  let editEndpoint = $state('')
  let selectedToolIds: string[] = $state([])
  let allowWrite = $state(false)
  let toolQuery = $state('')
  let syncedSignature = ''

  let connectOpen = $state(false)
  let toggling = $state(false)
  let savingMeta = $state(false)
  let removing = $state(false)
  let confirmMove = $state(false)
  let draftRevision = 0
  let discovering = $state(false)
  let syncingSelection = $state(false)
  let toolSyncFailed = $state(false)
  let disconnectingId: string | undefined = $state()

  // Metadata and tool drafts are tracked separately so saving or toggling one never discards
  // unsaved edits in the other section.
  let loadedServerId = ''
  let baseMeta = $state.raw({ name: '', endpoint: '' })
  const canSaveMetadata = $derived(
    !savingMeta &&
      !removing &&
      Boolean(editName.trim() && editEndpoint.trim()) &&
      (editName.trim() !== baseMeta.name || editEndpoint.trim() !== baseMeta.endpoint),
  )
  let baseTools = $state.raw({ ids: '', write: false })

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
        toolQuery = ''
        toolSyncFailed = false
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
      toastMcpFailure(
        {
          refused: `「${server.name}」を${server.enabled ? '無効' : '有効'}にできませんでした`,
          unknown: `「${server.name}」を更新できたか分かりません`,
        },
        error,
      )
      await Promise.allSettled([refreshAll(), onchanged()])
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
    if (!canSaveMetadata) return
    if (editEndpoint.trim() !== baseMeta.endpoint) confirmMove = true
    else void saveMetadata()
  }

  async function saveMetadata(): Promise<void> {
    if (!canSaveMetadata) return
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
    toolSyncFailed = true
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
        toolSyncFailed = result.failedAgents > 0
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
      toastMcpFailure(
        {
          refused: '認証情報を切断できませんでした',
          unknown: '認証情報を切断できたか分かりません',
        },
        error,
      )
      await Promise.allSettled([refreshAll(), onchanged()])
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

  const toolsChanged = $derived(
    sortedToolIds(selectedToolIds) !== baseTools.ids || allowWrite !== baseTools.write,
  )
  const toolNeedle = $derived(searchKey(toolQuery))
  const shownTools = $derived(
    (detail.current?.tools ?? []).filter((tool) => searchKey(tool.remoteName).includes(toolNeedle)),
  )
  const shownToolIds = $derived(
    shownTools.filter((tool) => !tool.rejection && tool.present).map((tool) => tool.toolId),
  )

  function selectShown(): void {
    selectedToolIds = [...new Set([...selectedToolIds, ...shownToolIds])]
  }

  function clearShown(): void {
    selectedToolIds = selectedToolIds.filter((id) => !shownToolIds.includes(id))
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
    {@const status = mcpConnectionStatus(data.credentials)}
    {@const connectionLabel = status === 'unconnected' ? '接続' : '再接続'}
    {@const selectableTools = data.tools.filter((t) => !t.rejection && t.present)}

    <header class="flex flex-wrap items-start justify-between gap-4">
      <McpServerIdentity {server} {status} />
      <div class="flex flex-wrap items-center gap-2">
        <Button type="button" onclick={() => (connectOpen = true)}>
          {connectionLabel}
        </Button>
        <Button
          type="button"
          variant={server.enabled ? 'secondary' : 'ghost'}
          disabled={toggling}
          onclick={() => void toggleEnabled()}
        >
          {server.enabled ? 'サーバーを無効化' : 'サーバーを有効化'}
        </Button>
      </div>
    </header>

    <Card.Root>
      <Card.Header>
        <Card.Title>基本設定</Card.Title>
        <Card.Description>表示名と公開 HTTPS エンドポイントを編集します。</Card.Description>
      </Card.Header>
      <Card.Content class="@container">
        <form class="flex flex-col gap-4 @xl:flex-row @xl:items-end" onsubmit={submitMetadata}>
          <McpServerFields
            editing
            bind:name={editName}
            bind:endpoint={editEndpoint}
            readonly={savingMeta}
          />
          <Button type="submit" variant="secondary" disabled={!canSaveMetadata}>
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
              <AlertDialog.Action variant="destructive" onclick={() => void saveMetadata()}>
                接続先を変更
              </AlertDialog.Action>
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Root>
      </Card.Content>
    </Card.Root>

    <Card.Root>
      <Card.Header>
        <Card.Title>認証状態</Card.Title>
        <Card.Description>
          {#if status === 'needs_reauth'}
            「再接続」からログインし直してください。
          {:else}
            保存した認証情報と有効期限を確認できます。
          {/if}
        </Card.Description>
      </Card.Header>
      <Card.Content>
        {#if data.credentials.length === 0}
          <p class="text-sm text-muted-foreground">
            登録済みの認証情報はありません。「接続」から接続方法を選んでください。
          </p>
        {:else}
          <Table.Records
            label="登録済みの MCP 認証情報"
            columns={[
              '種別',
              { label: '状態', class: 'w-[30%]' },
              { label: '有効期限', class: 'w-40' },
              { label: '操作', class: 'w-24 text-end' },
            ]}
          >
            {#each data.credentials as credential (credential.credentialId)}
              <Table.Record>
                <Table.RecordCell kind="title" class="font-semibold">
                  {MCP_CREDENTIAL_KIND_WORDS[credential.kind]}
                </Table.RecordCell>
                <Table.RecordCell kind="status">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <CredentialStatus status={credential.status} />
                    {#if credential.authState}
                      <span class="text-xs text-muted-foreground">
                        {MCP_AUTH_STATE_WORDS[credential.authState]}
                      </span>
                    {/if}
                  </div>
                </Table.RecordCell>
                <Table.RecordCell label="有効期限" class="text-xs text-muted-foreground">
                  {#if credential.expiresAt !== null}
                    {formatTime(credential.expiresAt)}
                  {:else}
                    {credential.expiryKnown ? '期限設定あり' : '無期限 / 不明'}
                  {/if}
                </Table.RecordCell>
                <Table.RecordCell kind="actions">
                  {#if credential.status !== 'revoked'}
                    <AlertDialog.Root>
                      <AlertDialog.Trigger
                        size="sm"
                        variant="ghost"
                        disabled={disconnectingId !== undefined}
                      >
                        {disconnectingId === credential.credentialId ? '切断中…' : '切断'}
                      </AlertDialog.Trigger>
                      <AlertDialog.Content>
                        <AlertDialog.Header>
                          <AlertDialog.Title>
                            「{server.name}」の認証を切断しますか？
                          </AlertDialog.Title>
                          <AlertDialog.Description>
                            この認証情報を使うエージェントは「{server.name}」のツールを使えなくなります。もう一度使うには接続し直してください。
                          </AlertDialog.Description>
                        </AlertDialog.Header>
                        <AlertDialog.Footer>
                          <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
                          <AlertDialog.Action
                            variant="destructive"
                            onclick={() => void disconnectCredential(credential)}
                          >
                            切断する
                          </AlertDialog.Action>
                        </AlertDialog.Footer>
                      </AlertDialog.Content>
                    </AlertDialog.Root>
                  {:else}
                    <span class="text-xs text-muted-foreground">切断済み</span>
                  {/if}
                </Table.RecordCell>
              </Table.Record>
            {/each}
          </Table.Records>
        {/if}
      </Card.Content>
    </Card.Root>

    <Card.Root>
      <Card.Header class="flex flex-row flex-wrap items-start justify-between gap-3">
        <div class="flex flex-col gap-1">
          <Card.Title>ツール一覧と権限</Card.Title>
          <Card.Description>
            選択したツールと書き込み権限は全エージェントに同期されます。エージェントごとに「できること」で連携をオフにできます。
          </Card.Description>
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={discovering || syncingSelection}
          onclick={() => void runDiscoverAndSync()}
        >
          <RefreshCw class="size-3.5" aria-hidden="true" />
          {discovering ? '取得中…' : 'ツールとアイコンを再取得'}
        </Button>
      </Card.Header>
      <Card.Content class="flex flex-col gap-4">
        {#if server.inspectionError}
          <Callout.Root variant="destructive">
            <Callout.Title>前回の取得でエラーが発生しました</Callout.Title>
            <Callout.Description>{mcpFailureWords(server.inspectionError)}</Callout.Description>
          </Callout.Root>
        {/if}

        {#if data.tools.length === 0}
          <p class="text-sm text-muted-foreground">
            取得済みのツール定義はありません。「ツールとアイコンを再取得」を実行して最新のツールを読み込んでください。
          </p>
        {:else}
          <SettingsList.Root>
            <SettingsList.SwitchRow
              label="書き込み操作を許可"
              hint="オフにすると、すべてのエージェントが読み取り専用になります。"
              bind:checked={allowWrite}
              disabled={syncingSelection || selectableTools.length === 0}
            />
          </SettingsList.Root>

          {#if data.tools.length >= TOOL_SEARCH_FROM}
            <SearchInput
              bind:value={toolQuery}
              label="ツールを検索"
              clearLabel="ツールの検索をクリア"
            />
          {/if}

          <Table.Records
            label="ツールの利用設定"
            columns={['ツール', { label: '状態', class: 'w-44 text-end' }]}
          >
            {#if shownTools.length === 0}
              <Table.Record>
                <Table.RecordCell kind="full" colspan={2} class="text-center text-muted-foreground">
                  一致するツールはありません。
                </Table.RecordCell>
              </Table.Record>
            {/if}
            {#each shownTools as tool (tool.toolId)}
              {@const selectable = !tool.rejection && tool.present}
              {@const isChecked = selectable && selectedToolIds.includes(tool.toolId)}
              <Table.Record>
                <Table.RecordCell kind="title">
                  <label
                    class="flex min-h-8 items-center gap-3 rounded-md font-semibold wrap-anywhere has-enabled:cursor-pointer pointer-coarse:min-h-10"
                  >
                    <Checkbox
                      checked={isChecked}
                      disabled={!selectable || syncingSelection}
                      aria-label={`${tool.remoteName} を有効にする`}
                      onchange={(event) => toggleTool(tool.toolId, event.currentTarget.checked)}
                    />
                    <span>{tool.remoteName}</span>
                  </label>
                </Table.RecordCell>
                <Table.RecordCell kind="status" class="text-end">
                  {#if tool.rejection}
                    <Badge variant="destructive">{formatMcpRejection(tool.rejection)}</Badge>
                  {:else if !tool.present}
                    <Badge variant="neutral">前回のみ</Badge>
                  {:else if isChecked}
                    <Badge variant="live">有効</Badge>
                  {:else}
                    <Badge variant="neutral">無効</Badge>
                  {/if}
                </Table.RecordCell>
              </Table.Record>
            {/each}
          </Table.Records>

          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={shownToolIds.length === 0 || syncingSelection}
                onclick={selectShown}
              >
                {toolNeedle ? '表示中を選択' : 'すべて選択'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!shownToolIds.some((id) => selectedToolIds.includes(id)) ||
                  syncingSelection}
                onclick={clearShown}
              >
                {toolNeedle ? '表示中を解除' : 'すべて解除'}
              </Button>
              <span class="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                {selectedToolIds.length} / {selectableTools.length} 件を選択中
              </span>
            </div>
            <Button
              type="button"
              disabled={(!toolsChanged && !toolSyncFailed && server.syncEnabled) ||
                syncingSelection ||
                discovering}
              onclick={() => void submitToolSync()}
            >
              {syncingSelection ? '反映中…' : '変更を反映'}
            </Button>
          </div>
        {/if}
      </Card.Content>
    </Card.Root>

    <footer class="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
      <p class="min-w-0 flex-1 basis-48 text-sm text-muted-foreground">
        削除すると、すべてのエージェントがこのサーバーのツールを使えなくなります。
      </p>
      <AlertDialog.Root>
        <AlertDialog.Trigger
          variant="destructive"
          disabled={removing || savingMeta || toggling || discovering || syncingSelection}
        >
          サーバーを削除
        </AlertDialog.Trigger>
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
              onclick={() => void removeServer(server.revision)}
            >
              削除する
            </AlertDialog.Action>
          </AlertDialog.Footer>
        </AlertDialog.Content>
      </AlertDialog.Root>
    </footer>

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
