<script lang="ts">
  import { previewLimit, artifactFormat } from '#entities/artifact/index.js'
  import { ArtifactPreview } from '#features/preview-artifact/index.js'
  import { useMount } from '#shared/lib/effects/index.js'
  import { downloadWorkspaceFile } from '../api/workspace.remote.js'
  import type { WorkspaceFileView } from '@kodama/agents/protocol'

  let { workspaceId, file }: { workspaceId: string; file: WorkspaceFileView } = $props()
  let bytes = $state.raw<Uint8Array | null | undefined>()
  let loading = $state(true)
  let error = $state<string | undefined>()
  let now = $state(Date.now())
  const metadata = $derived({ ...file, artifactId: file.fileId })
  const expired = $derived(file.expiresAt <= now)
  const format = $derived(artifactFormat(metadata))
  const oversized = $derived(file.size > previewLimit(format))

  useMount(() => {
    const timer = setInterval(() => (now = Date.now()), 1000)
    const id = file.fileId
    const ws = workspaceId
    let cancelled = false
    void (async () => {
      await Promise.resolve()
      if (cancelled) return
      if (expired) {
        loading = false
        error = '保存期限が切れています'
        return
      }
      if (oversized) {
        loading = false
        return
      }
      loading = true
      error = undefined
      bytes = undefined
      try {
        const result = await downloadWorkspaceFile({ workspaceId: ws, fileId: id })
        if (cancelled) return
        bytes = result
        if (result === null) error = 'ファイルを利用できません'
      } catch {
        if (!cancelled) error = 'ファイルを読み込めませんでした'
      } finally {
        if (!cancelled) loading = false
      }
    })()
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  })
</script>

<div class="min-w-0">
  {#if expired}
    <p role="status" class="text-xs text-muted-foreground">保存期限が切れています</p>
  {:else}
    <ArtifactPreview file={metadata} {bytes} {loading} {error} compact />
  {/if}
</div>
