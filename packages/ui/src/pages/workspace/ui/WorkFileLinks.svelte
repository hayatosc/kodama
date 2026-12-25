<script lang="ts">
  import FileText from '@lucide/svelte/icons/file-text'
  import { workspaceWorkFiles } from '../api/workspace.remote.js'
  import type { WorkspaceFileView } from '@kodama/agents/protocol'

  let {
    workspaceId,
    workId,
    onselect,
  }: {
    workspaceId: string
    workId: string
    onselect: (file: WorkspaceFileView) => void
  } = $props()

  const filesQuery = $derived(workspaceWorkFiles({ workspaceId, workId }))
</script>

{#each filesQuery.current ?? [] as file (file.fileId)}
  <button
    type="button"
    class="flex w-fit max-w-full items-center gap-1.5 rounded-full border bg-card px-3 py-1 text-xs text-muted-foreground hover:bg-accent"
    onclick={() => onselect(file)}
  >
    <FileText class="size-3.5 shrink-0" aria-hidden="true" strokeWidth={1.75} />
    <span class="min-w-0 truncate">{file.filename}</span>
  </button>
{/each}
