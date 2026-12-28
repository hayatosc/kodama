<script lang="ts">
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import Download from '@lucide/svelte/icons/download'
  import FileText from '@lucide/svelte/icons/file-text'
  import Trash2 from '@lucide/svelte/icons/trash-2'
  import Upload from '@lucide/svelte/icons/upload'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { useMount } from '#shared/lib/effects/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import {
    agentArtifacts,
    deleteWorkspaceFile,
    downloadWorkspaceFile,
    workspaceFile,
    importWorkspaceDmArtifact,
    uploadWorkspaceFile,
  } from '../api/workspace.remote.js'
  import WorkspaceFilePreview from './WorkspaceFilePreview.svelte'
  import type { AgentSummary, ArtifactMetadata, WorkspaceFileView } from '@kodama/agents/protocol'

  let {
    workspaceId,
    files,
    agents,
    members,
    selectedId,
    selectedFile,
    onrefresh,
    listState,
    onselect,
    onclose,
    onrequest,
    hasMore = false,
    onloadmore,
    disabled = false,
    onmissing,
  }: {
    workspaceId: string
    files: readonly WorkspaceFileView[]
    agents: readonly AgentSummary[]
    members: readonly { agentId: string; displayName: string }[]
    selectedId?: string | undefined
    selectedFile?: WorkspaceFileView | undefined
    onrefresh: () => Promise<void>
    listState: 'loading' | 'failed' | 'ready'
    onselect: (file: WorkspaceFileView) => void
    onclose: (file: WorkspaceFileView) => void
    onrequest: (file: WorkspaceFileView) => void
    hasMore?: boolean
    onloadmore?: () => void | Promise<void>
    disabled?: boolean
    onmissing?: () => void
  } = $props()

  let busy = $state(false)
  let error = $state<string | undefined>()
  let confirmDelete = $state<string | undefined>()
  let importing = $state(false)
  let memberId = $state('')
  let artifactId = $state('')
  const maxFileBytes = 10 * 1024 * 1024
  let uploadRequestId = $state(crypto.randomUUID())
  let uploadKey = ''
  let importRequestId = $state(crypto.randomUUID())
  let importKey = ''
  let expanded = $state(false)
  const visibleFiles = $derived(expanded ? files : files.slice(0, 3))
  const selectedQuery = $derived(
    selectedId !== undefined && !files.some((file) => file.fileId === selectedId)
      ? workspaceFile({ workspaceId, fileId: selectedId })
      : undefined,
  )
  const selected = $derived(
    selectedId === undefined
      ? undefined
      : (files.find((file) => file.fileId === selectedId) ??
          selectedFile ??
          (selectedQuery?.error === undefined ? selectedQuery?.current : undefined)),
  )
  const missing = $derived(
    selectedId !== undefined &&
      selected === undefined &&
      selectedQuery?.current !== null &&
      selectedQuery?.error !== undefined,
  )
  let artifactCursor = $state<string | undefined>()
  let olderArtifacts = $state<ArtifactMetadata[]>([])
  const artifactsQuery = $derived(
    memberId === ''
      ? undefined
      : agentArtifacts({
          agentId: memberId,
          ...(artifactCursor === undefined ? {} : { cursor: artifactCursor }),
        }),
  )
  const artifacts = $derived([
    ...olderArtifacts,
    ...(artifactsQuery?.current ?? []).filter(
      (artifact) => !olderArtifacts.some((old) => old.artifactId === artifact.artifactId),
    ),
  ])
  function loadMoreArtifacts(): void {
    const current = artifactsQuery?.current ?? []
    const last = current.at(-1)
    if (last === undefined) return
    olderArtifacts = [...olderArtifacts, ...current]
    artifactCursor = last.artifactId
  }
  const activeMembers = $derived(
    members.filter((member) => {
      const agent = agents.find((item) => item.agentId === member.agentId)
      return agent?.kind === 'working' && agent.status === 'active'
    }),
  )

  function sizeText(size: number): string {
    if (size < 1024) return `${size} B`
    if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`
    return `${(size / (1024 * 1024)).toFixed(1)} MB`
  }
  function expiryText(at: number): string {
    return new Date(at).toLocaleString('ja-JP', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  }
  function authorName(file: WorkspaceFileView): string {
    if (file.sourceKind === 'operator') return 'あなた'
    const agent = agents.find((item) => item.agentId === file.authorAgentId)
    return agent?.displayName ?? 'メンバー'
  }
  function sourceText(file: WorkspaceFileView): string {
    if (file.sourceKind === 'work') return '作業の成果物'
    if (file.sourceKind === 'dm_import') return 'DMから共有'
    return 'アップロード'
  }
  let destroyed = false
  useMount(() => () => {
    destroyed = true
  })
  function open(file: WorkspaceFileView): void {
    if (!destroyed && file.workspaceId === workspaceId) onselect(file)
  }
  async function refreshFiles(): Promise<void> {
    if (destroyed) return
    await onrefresh().catch(() => undefined)
  }
  async function upload(event: Event): Promise<void> {
    const input = event.currentTarget
    if (!(input instanceof HTMLInputElement)) return
    const file = input.files?.[0]
    input.value = ''
    if (file === undefined || busy || disabled) return
    if (file.size > maxFileBytes) {
      error = 'ファイルサイズが上限を超えています'
      return
    }
    busy = true
    error = undefined
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      const mediaType = file.type || 'application/octet-stream'
      const key = JSON.stringify([workspaceId, file.name, mediaType, digest.join(',')])
      if (key !== uploadKey) {
        uploadKey = key
        uploadRequestId = crypto.randomUUID()
      }
      const uploaded = await uploadWorkspaceFile({
        workspaceId,
        requestId: uploadRequestId,
        filename: file.name,
        mediaType,
        bytes,
      })
      uploadRequestId = crypto.randomUUID()
      open(uploaded)
      await refreshFiles()
    } catch (failure) {
      error = formatFailureReason(failure)
    } finally {
      busy = false
    }
  }
  async function remove(file: WorkspaceFileView): Promise<void> {
    if (busy || disabled) return
    busy = true
    error = undefined
    try {
      await deleteWorkspaceFile({
        workspaceId,
        requestId: crypto.randomUUID(),
        fileId: file.fileId,
      })
      confirmDelete = undefined
      if (destroyed || file.workspaceId !== workspaceId) return
      if (selectedId === file.fileId) onclose(file)
      await refreshFiles()
    } catch (failure) {
      error = formatFailureReason(failure)
    } finally {
      busy = false
    }
  }
  async function importDm(): Promise<void> {
    if (busy || disabled || memberId === '' || artifactId === '') return
    const key = `${memberId}:${artifactId}`
    if (key !== importKey) {
      importKey = key
      importRequestId = crypto.randomUUID()
    }
    busy = true
    error = undefined
    try {
      const imported = await importWorkspaceDmArtifact({
        workspaceId,
        requestId: importRequestId,
        agentId: memberId,
        artifactId,
      })
      importRequestId = crypto.randomUUID()
      importing = false
      artifactId = ''
      open(imported)
      await refreshFiles()
    } catch (failure) {
      error = formatFailureReason(failure)
    } finally {
      busy = false
    }
  }
  async function save(file: WorkspaceFileView): Promise<void> {
    error = undefined
    try {
      const data = await downloadWorkspaceFile({ workspaceId, fileId: file.fileId })
      if (data === null) {
        error = 'ファイルを保存できませんでした'
        return
      }
      const url = URL.createObjectURL(
        new Blob([new Uint8Array(data)], { type: 'application/octet-stream' }),
      )
      const link = document.createElement('a')
      link.href = url
      link.download = file.filename
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch {
      error = 'ファイルを保存できませんでした'
    }
  }
  function closePreview(file: WorkspaceFileView): void {
    onclose(file)
  }
</script>

<div class="flex min-w-0 flex-col gap-3">
  {#if selectedId === undefined}
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-xs font-normal text-muted-foreground">ファイル</h2>
      <label
        class={cn(
          'inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground',
          disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-muted',
        )}
      >
        <Upload class="size-3.5" aria-hidden="true" />
        アップロード
        <input
          class="sr-only"
          type="file"
          aria-label="ファイルをアップロード"
          disabled={busy || disabled}
          onchange={(event) => void upload(event)}
        />
      </label>
    </div>
  {/if}
  {#if error}<p role="alert" class="text-xs text-destructive">{error}</p>{/if}
  {#if missing}
    <p role="alert" class="text-xs text-destructive">ファイルは削除されたか利用できません</p>
    {#if onmissing}
      <Button variant="secondary" size="sm" class="self-start" onclick={onmissing}>戻る</Button>
    {/if}
  {/if}
  {#if disabled}
    <p class="text-xs text-muted-foreground">アーカイブ中のためファイルは変更できません</p>
  {/if}
  {#if selected !== undefined}
    <section class="flex min-w-0 flex-col gap-4 px-1" aria-label="ファイルプレビュー">
      <div class="flex items-start gap-2">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="ファイルを閉じる"
          onclick={() => closePreview(selected)}
        >
          <ArrowLeft aria-hidden="true" />
        </Button>
        <div class="min-w-0 flex-1">
          <p class="text-sm font-semibold wrap-anywhere" title={selected.filename}>
            {selected.filename}
          </p>
          <p class="text-xs text-muted-foreground">
            {sourceText(selected)} · {authorName(selected)} · {sizeText(selected.size)} · 期限
            {expiryText(selected.expiresAt)}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="ダウンロード"
          onclick={() => void save(selected)}
        >
          <Download aria-hidden="true" />
        </Button>
      </div>
      {#key `${workspaceId}:${selected.fileId}`}
        <WorkspaceFilePreview {workspaceId} file={selected} />
      {/key}
      {#if !disabled}
        <Button
          variant="secondary"
          size="sm"
          class="self-start rounded-full"
          onclick={() => onrequest(selected)}
        >
          このファイルについて依頼
        </Button>
      {/if}
    </section>
  {:else if selectedId !== undefined}
    {#if !missing}
      <p role="status" class="text-sm text-muted-foreground">ファイルを読み込んでいます…</p>
    {/if}
  {:else}
    {#if listState === 'failed'}
      <div role="alert" class="flex flex-wrap items-center gap-2 text-sm">
        ファイル一覧を読み込めませんでした
        <Button size="sm" variant="secondary" onclick={() => void refreshFiles()}>
          再読み込み
        </Button>
      </div>
    {:else if listState === 'loading'}
      <p role="status" class="text-xs text-muted-foreground">ファイル一覧を読み込んでいます…</p>
    {:else if files.length === 0}
      <p class="text-xs text-muted-foreground">共有ファイルはまだありません。</p>
    {/if}
    {#if files.length > 0}
      <ul class="flex flex-col gap-2">
        {#each visibleFiles as file (file.fileId)}
          <li class="flex min-w-0 flex-col gap-1 rounded-lg border p-2">
            <div class="flex items-start gap-2">
              <FileText class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <button class="min-w-0 flex-1 text-start" onclick={() => open(file)}>
                <span class="block truncate text-sm" title={file.filename}>
                  {file.filename}
                </span>
                <span class="block truncate text-xs text-muted-foreground">
                  {sourceText(file)} · {authorName(file)} · {sizeText(file.size)} · 期限
                  {expiryText(file.expiresAt)}
                </span>
              </button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`${file.filename} を削除`}
                disabled={busy || disabled}
                onclick={() => (confirmDelete = file.fileId)}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
            {#if confirmDelete === file.fileId}
              <div class="flex flex-wrap items-center gap-2 text-xs">
                <span>このファイルを削除しますか？</span>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy || disabled}
                  onclick={() => void remove(file)}
                >
                  削除する
                </Button>
                <Button size="sm" variant="ghost" onclick={() => (confirmDelete = undefined)}>
                  やめる
                </Button>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
      {#if files.length > 3}
        <Button variant="ghost" size="sm" class="self-start" onclick={() => (expanded = !expanded)}>
          {expanded ? '折りたたむ' : 'すべて表示'}
        </Button>
      {/if}
      {#if hasMore && onloadmore}
        <Button variant="ghost" size="sm" class="self-start" onclick={() => void onloadmore()}>
          もっと読み込む
        </Button>
      {/if}
    {/if}
    <div class="flex flex-col gap-2 border-t pt-3">
      {#if !importing}
        <Button
          variant="ghost"
          size="sm"
          class="self-start"
          disabled={busy || disabled}
          onclick={() => (importing = true)}
        >
          DMの成果物を共有
        </Button>
      {:else}
        <p class="text-xs text-muted-foreground">
          DMの成果物は独立したコピーとしてこの部屋に保存されます。
        </p>
        <select
          class="h-8 w-full rounded-md border bg-background px-2 text-xs"
          aria-label="共有するメンバー"
          value={memberId}
          onchange={(event) => {
            memberId = event.currentTarget.value
            artifactId = ''
            artifactCursor = undefined
            olderArtifacts = []
          }}
        >
          <option value="">メンバーを選択</option>
          {#each activeMembers as member (member.agentId)}
            <option value={member.agentId}>{member.displayName}</option>
          {/each}
        </select>
        {#if artifactsQuery?.error}
          <div role="alert" class="flex flex-wrap items-center gap-2 text-sm">
            DMの成果物を読み込めませんでした
            <Button
              size="sm"
              variant="secondary"
              onclick={() => void artifactsQuery?.refresh().catch(() => undefined)}
            >
              再読み込み
            </Button>
          </div>
        {:else if artifactsQuery && artifactsQuery.current === undefined}
          <p role="status" class="text-xs text-muted-foreground">DMの成果物を読み込んでいます…</p>
        {:else if artifactsQuery && artifacts.length === 0}
          <p class="text-xs text-muted-foreground">共有できる成果物はありません。</p>
        {/if}
        {#if memberId !== '' && artifacts.length > 0}
          <select
            class="h-8 w-full rounded-md border bg-background px-2 text-xs"
            aria-label="共有する成果物"
            value={artifactId}
            onchange={(event) => (artifactId = event.currentTarget.value)}
          >
            <option value="">成果物を選択</option>
            {#each artifacts as artifact (artifact.artifactId)}
              <option value={artifact.artifactId}>
                {artifact.filename} ·
                {new Date(artifact.createdAt).toLocaleString('ja-JP', {
                  year: 'numeric',
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
                ·
                {sizeText(artifact.size)}
              </option>
            {/each}
          </select>
          {#if artifactsQuery?.current && artifactsQuery.current.length >= 50}
            <Button size="sm" variant="ghost" onclick={loadMoreArtifacts}>もっと見る</Button>
          {/if}
        {/if}
        <div class="flex gap-2">
          <Button
            size="sm"
            disabled={busy || disabled || !artifacts.some((item) => item.artifactId === artifactId)}
            onclick={() => void importDm()}
          >
            共有する
          </Button>
          <Button size="sm" variant="ghost" onclick={() => (importing = false)}>やめる</Button>
        </div>
      {/if}
    </div>
  {/if}
</div>
