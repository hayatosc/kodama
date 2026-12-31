<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import { useToolTime } from '../model/elapsed.svelte.js'
  import ToolSummary from './ToolSummary.svelte'
  import type { Snippet } from 'svelte'

  let {
    name,
    summary,
    running,
    open = $bindable(false),
    class: className,
    children,
  }: {
    name: string
    summary?: string
    running?: { startedAt?: number | undefined; durationMs: number } | undefined
    open?: boolean
    class?: string
    children: Snippet
  } = $props()

  const time = useToolTime(() =>
    running ? { ...running, state: 'running' } : { state: 'done', durationMs: 0 },
  )
</script>

<details
  bind:open
  data-slot="tool-run"
  data-state={running ? 'running' : 'done'}
  class={cn('@container/tool', className)}
>
  <ToolSummary
    {name}
    {summary}
    state={running ? 'running' : 'done'}
    note={running ? time.current : undefined}
  />
  <div class="ms-2 mt-1 flex flex-col gap-2 border-s ps-3">{@render children()}</div>
</details>
