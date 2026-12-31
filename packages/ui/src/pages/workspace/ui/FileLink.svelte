<script lang="ts">
  import { resolve } from '$app/paths'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { saveFile } from '#shared/lib/save-file.js'
  import { toast } from '#shared/ui/toast/index.js'
  import type { Snippet } from 'svelte'

  let {
    agentId,
    file,
    class: className,
    children,
  }: {
    agentId: string
    file: { artifactId: string; filename: string }
    class?: string
    children: Snippet
  } = $props()

  let loading = $state(false)

  async function save(link: HTMLAnchorElement): Promise<void> {
    if (loading) return
    loading = true
    try {
      const response = await fetch(link.href)
      if (!response.ok) {
        toast(`「${file.filename}」をダウンロードできませんでした`, {
          description:
            response.status === 404
              ? 'ファイルの保存期限が切れたか、削除されています。'
              : formatFailureReason('service_unavailable'),
          variant: 'destructive',
        })
        return
      }
      saveFile(await response.blob(), file.filename)
    } catch {
      toast(`「${file.filename}」をダウンロードできませんでした`, {
        description: formatFailureReason('offline'),
        variant: 'destructive',
      })
    } finally {
      loading = false
    }
  }
</script>

<a
  href={resolve('/api/agents/[id]/files/[file]', { id: agentId, file: file.artifactId })}
  download={file.filename}
  title={file.filename}
  aria-busy={loading}
  class={className}
  onclick={(event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    void save(event.currentTarget)
  }}
>
  {@render children()}
  <span class="sr-only">をダウンロード</span>
</a>
