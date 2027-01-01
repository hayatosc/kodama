<script lang="ts">
  import FileText from '@lucide/svelte/icons/file-text'
  import { watch } from '#shared/lib/effects/index.js'
  import { workspaceWorkFiles } from '#widgets/app-shell/@x/workspace-work-panel.js'
  import type { WorkspaceFileView } from '@kodama/agents/protocol'

  let {
    workspaceId,
    workId,
    epoch,
    heading,
    onselect,
  }: {
    workspaceId: string
    workId: string
    epoch?: number | string
    heading?: string
    onselect: (file: WorkspaceFileView) => void
  } = $props()

  const filesQuery = $derived(workspaceWorkFiles({ workspaceId, workId }))
  const files = $derived(filesQuery.current ?? [])

  watch(
    () => epoch,
    () => {
      void filesQuery.refresh().catch(() => undefined)
    },
  )
</script>

{#if files.length > 0}
  {#if heading !== undefined}
    <section class="flex flex-col gap-2">
      <h3 class="text-xs text-muted-foreground">{heading}</h3>
      <div class="flex flex-wrap gap-2">
        {#each files as file (file.fileId)}
          <button
            type="button"
            class="flex w-fit max-w-full items-center gap-1.5 rounded-full border bg-card px-3 py-1 text-xs text-muted-foreground hover:bg-accent"
            onclick={() => onselect(file)}
          >
            <FileText class="size-3.5 shrink-0" aria-hidden="true" strokeWidth={1.75} />
            <span class="min-w-0 truncate">{file.filename}</span>
          </button>
        {/each}
      </div>
    </section>
  {:else}
    {#each files as file (file.fileId)}
      <button
        type="button"
        class="flex w-fit max-w-full items-center gap-1.5 rounded-full border bg-card px-3 py-1 text-xs text-muted-foreground hover:bg-accent"
        onclick={() => onselect(file)}
      >
        <FileText class="size-3.5 shrink-0" aria-hidden="true" strokeWidth={1.75} />
        <span class="min-w-0 truncate">{file.filename}</span>
      </button>
    {/each}
  {/if}
{/if}
