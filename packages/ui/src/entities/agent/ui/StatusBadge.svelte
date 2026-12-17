<script lang="ts">
  import { cn, variants } from '#shared/lib/utils.js'
  import { badgeVariants, type BadgeVariant } from '#shared/ui/badge/index.js'
  import { STATUS_WORDS, type RunState } from '../model/status.js'

  let {
    status,
    label,
    dotOnly = false,
    class: className,
  }: {
    status: RunState
    label?: string
    dotOnly?: boolean
    class?: string
  } = $props()

  const word = $derived(label ?? STATUS_WORDS[status])

  const badgeTone: Record<RunState, BadgeVariant> = {
    live: 'live',
    running: 'running',
    queued: 'neutral',
    paused: 'neutral',
    error: 'destructive',
    done: 'neutral',
    archived: 'neutral',
  }

  const dotVariants = variants({
    base: 'size-2 shrink-0 rounded-full border border-transparent',
    variants: {
      status: {
        live: 'bg-live',
        running: 'bg-running motion-safe:animate-running',
        queued: 'border-muted-foreground',
        paused: 'rounded-xs border-muted-foreground',
        error: 'bg-destructive',
        done: 'bg-muted-foreground',
        archived: 'bg-muted-foreground',
      },
    },
  })
</script>

{#snippet dot()}
  <span data-status={status} class={dotVariants({ status })} aria-hidden="true"></span>
{/snippet}

{#if dotOnly}
  <span data-slot="status-badge" class={cn('inline-flex', className)}>
    {@render dot()}<span class="sr-only">{word}</span>
  </span>
{:else}
  <span
    data-slot="status-badge"
    class={badgeVariants({ variant: badgeTone[status], class: className })}
  >
    {@render dot()}{word}
  </span>
{/if}
