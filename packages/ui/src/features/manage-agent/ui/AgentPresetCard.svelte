<script lang="ts">
  import Clock from '@lucide/svelte/icons/clock'
  import { AgentAvatar } from '#entities/agent/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { presetLook } from '../model/preset-look.js'
  import type { AgentPresetSummary } from '@kodama/agents/protocol'
  import type { Snippet } from 'svelte'

  let {
    preset,
    heading = 'h3',
    pending = false,
    children,
  }: {
    preset: AgentPresetSummary
    heading?: 'h3' | 'h5'
    pending?: boolean
    children: Snippet
  } = $props()

  const id = $props.id()
  const look = $derived(presetLook(preset))
  let hovered = $state(false)
  let focused = $state(false)
  const excited = $derived(pending || hovered || focused)
</script>

<div class="@container">
  <article
    aria-labelledby={id}
    class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 rounded-xl border bg-card p-3 wrap-anywhere @xl:grid-cols-[auto_minmax(0,1fr)_auto] @xl:items-start @xl:gap-x-4 @xl:p-5"
    onmouseenter={() => (hovered = true)}
    onmouseleave={() => (hovered = false)}
    onfocusin={() => (focused = true)}
    onfocusout={() => (focused = false)}
  >
    <AgentAvatar
      {...look.identity}
      pose={excited ? look.hoverPose : look.idlePose}
      prop={excited ? null : look.prop}
      size={56}
      class="@xl:row-span-2"
      badge={false}
    />
    <div class="flex flex-wrap items-center gap-1.5">
      <svelte:element this={heading} {id} class="type-lg font-semibold">
        {preset.displayName}
      </svelte:element>
      <Badge variant="neutral">{preset.tagline}</Badge>
    </div>
    <div class="col-span-2 flex min-w-0 flex-col gap-2.5 @xl:col-span-1 @xl:col-start-2">
      <p class="text-sm/relaxed text-muted-foreground">{preset.summary}</p>

      {#if preset.highlights.length > 0}
        <ul class="flex flex-wrap gap-1.5">
          {#each preset.highlights as highlight (highlight)}
            <li
              class="rounded-full bg-muted px-2.5 py-0.5 text-xs font-semibold text-foreground/80"
            >
              {highlight}
            </li>
          {/each}
        </ul>
      {/if}

      {#if preset.scheduleSummaries.length > 0}
        <ul class="flex flex-col gap-1 border-t pt-2.5">
          {#each preset.scheduleSummaries as scheduleSummary (scheduleSummary)}
            <li class="flex items-start gap-1.5 text-xs text-muted-foreground">
              <Clock class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" strokeWidth={1.75} />
              <span>{scheduleSummary}</span>
            </li>
          {/each}
        </ul>
      {/if}
    </div>

    <div class="col-span-2 grid @xl:col-span-1 @xl:col-start-3 @xl:row-start-1">
      {@render children()}
    </div>
  </article>
</div>
