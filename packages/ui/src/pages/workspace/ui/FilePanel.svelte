<script lang="ts">
  import FileText from '@lucide/svelte/icons/file-text'
  import Trash2 from '@lucide/svelte/icons/trash-2'
  import Upload from '@lucide/svelte/icons/upload'
  import { formatFileSize } from '#entities/artifact/index.js'
  import { fitPhoto } from '#features/compose-message/index.js'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { createRepeatable, requestIds } from '#shared/api/request-ids.js'
  import { formatDayTime } from '#shared/lib/dates.js'
  import { useMount } from '#shared/lib/effects/index.js'
  import { Button, buttonVariants } from '#shared/ui/button/index.js'
  import { Loading } from '#shared/ui/loading/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import { uploadWorkspaceFile } from '../api/upload.js'
  import {
    agentArtifacts,
    deleteWorkspaceFile,
    importWorkspaceDmArtifact,
  } from '../api/workspace.remote.js'
  import SendingNote from './SendingNote.svelte'
  import type { UploadOptions } from '#shared/api/upload.js'
  import type { AgentSummary, ArtifactMetadata, WorkspaceFileView } from '@kodama/agents/protocol'

  let {
    workspaceId,
    files,
    agents,
    members,
    onrefresh,
    listState,
    onselect,
    hasMore = false,
    onloadmore,
    disabled = false,
  }: {
    workspaceId: string
    files: readonly WorkspaceFileView[]
    agents: readonly AgentSummary[]
    members: readonly { agentId: string; displayName: string }[]
    onrefresh: () => Promise<void>
    listState: 'loading' | 'failed' | 'ready'
    onselect: (file: WorkspaceFileView) => void
    hasMore?: boolean
    onloadmore?: () => void | Promise<void>
    disabled?: boolean
  } = $props()

  let busy = $state(false)
  let uploading = $state<{ sent: number; cancel: () => void }>()
  let error = $state<string | undefined>()
  let confirmDelete = $state<string | undefined>()
  let importing = $state(false)
  let memberId = $state('')
  let artifactId = $state('')
  /** Agents cannot look at a larger image. */
  const SHOWN_IMAGE_BYTES = 4 * 1024 * 1024
  const uploadIds = requestIds()
  const repeatable = createRepeatable()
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
  function fail(title: string, failure: unknown): void {
    const reason = formatFailureReason(failure)
    if (destroyed) toast(title, { description: reason, variant: 'destructive' })
    else error = `${title}。${reason}`
  }
  function open(file: WorkspaceFileView): void {
    if (!destroyed && file.workspaceId === workspaceId) onselect(file)
  }
  async function refreshFiles(): Promise<void> {
    if (destroyed) return
    await onrefresh().catch(() => undefined)
  }
  async function share(file: File, options: UploadOptions): Promise<WorkspaceFileView> {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))
    const key = JSON.stringify([workspaceId, file.name, file.type, digest.join(',')])
    const requestId = uploadIds.for(key)
    const uploaded = await uploadWorkspaceFile({ workspaceId, requestId, file }, options)
    uploadIds.done(key)
    return uploaded
  }
  async function upload(event: Event): Promise<void> {
    const input = event.currentTarget
    if (!(input instanceof HTMLInputElement)) return
    const chosen = Array.from(input.files ?? [])
    input.value = ''
    if (chosen.length === 0 || busy || disabled) return
    const controller = new AbortController()
    busy = true
    error = undefined
    let uploaded: WorkspaceFileView | undefined
    const failed: { name: string; failure: unknown }[] = []
    for (const [index, file] of chosen.entries()) {
      if (controller.signal.aborted) break
      try {
        const progress = (sent: number) => {
          uploading = { sent: (index + sent) / chosen.length, cancel: () => controller.abort() }
        }
        progress(0)
        uploaded = await share(await fitPhoto(file, SHOWN_IMAGE_BYTES), {
          signal: controller.signal,
          onprogress: progress,
        })
      } catch (failure) {
        if (!controller.signal.aborted) failed.push({ name: file.name, failure })
      }
    }
    busy = false
    uploading = undefined
    const [first] = failed
    if (first) {
      const names = failed.map(({ name }) => name).join('、')
      fail(`${names}をアップロードできませんでした`, first.failure)
    } else if (uploaded && chosen.length === 1) open(uploaded)
    await refreshFiles()
  }
  async function remove(file: WorkspaceFileView): Promise<void> {
    if (busy || disabled) return
    busy = true
    error = undefined
    try {
      await repeatable(['delete', file.fileId], (requestId) =>
        deleteWorkspaceFile({ workspaceId, requestId, fileId: file.fileId }),
      )
      confirmDelete = undefined
      if (destroyed || file.workspaceId !== workspaceId) return
      await refreshFiles()
    } catch (failure) {
      fail(`${file.filename}を削除できませんでした`, failure)
    } finally {
      busy = false
    }
  }
  async function importDm(): Promise<void> {
    if (busy || disabled || memberId === '' || artifactId === '') return
    busy = true
    error = undefined
    try {
      const imported = await repeatable(['import', memberId, artifactId], (requestId) =>
        importWorkspaceDmArtifact({ workspaceId, requestId, agentId: memberId, artifactId }),
      )
      importing = false
      artifactId = ''
      open(imported)
      await refreshFiles()
    } catch (failure) {
      fail('DMのファイルを共有できませんでした', failure)
    } finally {
      busy = false
    }
  }
</script>

<div class="flex min-w-0 flex-col gap-3">
  <div class="flex items-center justify-between gap-2">
    <h2 class="text-xs font-normal text-muted-foreground">ファイル</h2>
    <label
      class={buttonVariants({
        size: 'sm',
        variant: 'secondary',
        class:
          'relative cursor-pointer gap-1 rounded-full px-3 text-xs has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring has-disabled:pointer-events-none has-disabled:opacity-40',
      })}
    >
      <Upload class="size-3.5" aria-hidden="true" />
      アップロード
      <input
        class="sr-only"
        type="file"
        multiple
        aria-label="ファイルをアップロード"
        disabled={busy || disabled}
        onchange={(event) => void upload(event)}
      />
    </label>
  </div>
  {#if uploading}
    <SendingNote sent={uploading.sent} oncancel={uploading.cancel} />
  {/if}
  {#if error}<p role="alert" class="text-xs text-destructive">{error}</p>{/if}
  {#if disabled}
    <p class="text-xs text-muted-foreground">アーカイブ中のためファイルは変更できません</p>
  {/if}
  {#if listState === 'failed'}
    <div role="alert" class="flex flex-wrap items-center gap-2 text-sm">
      ファイル一覧を読み込めませんでした
      <Button size="sm" variant="secondary" onclick={() => void refreshFiles()}>再読み込み</Button>
    </div>
  {:else if listState === 'loading'}
    <Loading class="text-xs" label="ファイル一覧を読み込んでいます…" onretry={refreshFiles} />
  {:else if files.length === 0}
    <p class="text-xs text-muted-foreground">共有ファイルはまだありません。</p>
  {/if}
  {#if files.length > 0}
    <ul class="flex flex-col gap-2">
      {#each files as file (file.fileId)}
        <li class="flex min-w-0 flex-col gap-1 rounded-lg border p-2">
          <div class="flex items-start gap-2">
            <FileText class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <button class="min-w-0 flex-1 text-start" onclick={() => open(file)}>
              <span class="block truncate text-sm" title={file.filename}>
                {file.filename}
              </span>
              <span class="block truncate text-xs text-muted-foreground">
                {sourceText(file)} · {authorName(file)} · {formatFileSize(file.size)} · 期限
                {formatDayTime(file.expiresAt)}
              </span>
            </button>
            <Button
              variant="ghost"
              size="icon-sm"
              class="text-muted-foreground hover:bg-destructive-soft hover:text-destructive"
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
      <Select.Root
        class="w-full"
        aria-label="共有するメンバー"
        value={memberId}
        onchange={(event) => {
          memberId = event.currentTarget.value
          artifactId = ''
          artifactCursor = undefined
          olderArtifacts = []
        }}
      >
        <Select.Item value="">メンバーを選択</Select.Item>
        {#each activeMembers as member (member.agentId)}
          <Select.Item value={member.agentId}>{member.displayName}</Select.Item>
        {/each}
      </Select.Root>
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
        <Loading
          class="text-xs"
          label="DMの成果物を読み込んでいます…"
          onretry={() => artifactsQuery && readAgain(artifactsQuery)}
        />
      {:else if artifactsQuery && artifacts.length === 0}
        <p class="text-xs text-muted-foreground">共有できる成果物はありません。</p>
      {/if}
      {#if memberId !== '' && artifacts.length > 0}
        <Select.Root
          class="w-full"
          aria-label="共有する成果物"
          value={artifactId}
          onchange={(event) => (artifactId = event.currentTarget.value)}
        >
          <Select.Item value="">成果物を選択</Select.Item>
          {#each artifacts as artifact (artifact.artifactId)}
            <Select.Item value={artifact.artifactId}>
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
              {formatFileSize(artifact.size)}
            </Select.Item>
          {/each}
        </Select.Root>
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
</div>
