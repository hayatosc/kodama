<script lang="ts">
  import Clock from '@lucide/svelte/icons/clock'
  import { AgentAvatar } from '#entities/agent/index.js'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { held } from '#shared/lib/last-value.svelte.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import { agentPresets } from '../api/agent-management.remote.js'
  import { reportCreateFromPreset } from '../model/lifecycle.js'
  import { presetLook } from '../model/preset-look.js'
  import type { AgentPresetSummary, AgentSummary } from '@kodama/agents/protocol'

  let {
    open = $bindable(false),
    oncreated,
  }: {
    open?: boolean
    oncreated?: (agent: AgentSummary) => void | Promise<void>
  } = $props()

  const presetRead = held(() => (open ? agentPresets() : undefined), undefined)
  const presetQuery = $derived(presetRead.current)
  const presets = $derived(presetQuery?.current ?? [])

  function blankView() {
    const view = $state<{
      hoveredPresetId?: string | undefined
      attempt?: { presetId: string; requestId: string }
    }>({})
    return view
  }

  const opened = held(() => (open ? blankView() : undefined), blankView())
  const view = $derived(opened.current)
  let pending = $state<{ requestId: string; presetId: string } | undefined>()
  const saving = $derived(pending !== undefined)

  async function addPreset(preset: AgentPresetSummary): Promise<void> {
    if (saving || preset.kind !== 'working') return
    const current = view
    const requestId =
      current.attempt?.presetId === preset.id ? current.attempt.requestId : crypto.randomUUID()
    current.attempt = { presetId: preset.id, requestId }
    pending = { requestId, presetId: preset.id }
    try {
      const created = await reportCreateFromPreset({ requestId, presetId: preset.id })
      if (!created || view !== current) return
      open = false
      try {
        await oncreated?.(created)
      } catch (failure) {
        toast('エージェントは作成されましたが、画面を更新できませんでした', {
          description: formatFailureReason(failure),
          variant: 'destructive',
        })
      }
    } finally {
      if (pending?.requestId === requestId) pending = undefined
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content closeLabel="プリセットから作成を閉じる" class="w-3xl">
    <Dialog.Header>
      <Dialog.Title>プリセットから作成</Dialog.Title>
      <Dialog.Description>気になる小鳥をワンクリックでお迎えできます。</Dialog.Description>
    </Dialog.Header>

    {#if presetQuery?.error}
      <div
        class="flex flex-col items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm"
      >
        <p class="text-destructive">
          プリセット一覧を読み込めませんでした: {formatFailureReason(presetQuery.error)}
        </p>
        <Button variant="secondary" size="sm" onclick={() => void presetQuery?.refresh()}>
          再試行
        </Button>
      </div>
    {:else if presetQuery?.loading && presets.length === 0}
      <p class="text-sm text-muted-foreground">読み込み中…</p>
    {:else if presets.length === 0}
      <p class="text-sm text-muted-foreground">利用できるプリセットはありません。</p>
    {:else}
      <ul class="flex flex-col gap-3">
        {#each presets as preset (preset.id)}
          {const look = $derived(presetLook(preset))}
          {const excited = $derived(
            view.hoveredPresetId === preset.id || pending?.presetId === preset.id,
          )}
          <li
            class="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-5 rounded-2xl border bg-card p-5 shadow-sm transition-[transform,box-shadow,border-color] duration-150 hover:-translate-y-0.5 hover:border-foreground/25 hover:shadow-lg max-sm:grid-cols-[auto_minmax(0,1fr)]"
            onmouseenter={() => (view.hoveredPresetId = preset.id)}
            onmouseleave={() => {
              if (view.hoveredPresetId === preset.id) view.hoveredPresetId = undefined
            }}
            onfocusin={() => (view.hoveredPresetId = preset.id)}
            onfocusout={() => {
              if (view.hoveredPresetId === preset.id) view.hoveredPresetId = undefined
            }}
          >
            <AgentAvatar
              {...look.identity}
              pose={excited ? look.hoverPose : look.idlePose}
              prop={excited ? null : look.prop}
              size={72}
              badge={false}
            />

            <div class="flex min-w-0 flex-col gap-2.5">
              <div class="flex flex-col gap-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="type-lg font-semibold tracking-tight">{preset.displayName}</span>
                  <Badge variant="neutral">{preset.tagline}</Badge>
                </div>
                <p class="text-sm/relaxed text-muted-foreground">{preset.summary}</p>
              </div>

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
                      <Clock
                        class="mt-0.5 size-3.5 shrink-0"
                        aria-hidden="true"
                        strokeWidth={1.75}
                      />
                      <span>{scheduleSummary}</span>
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>

            {#if preset.kind === 'dedicated'}
              <Badge variant="live" class="shrink-0 max-sm:col-span-2 max-sm:justify-self-end">
                常駐中
              </Badge>
            {:else}
              <Button
                type="button"
                class="shrink-0 rounded-full px-4 max-sm:col-span-2 max-sm:justify-self-end"
                disabled={saving}
                onclick={() => void addPreset(preset)}
              >
                {pending?.presetId === preset.id ? 'お迎え中' : 'お迎えする'}
              </Button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </Dialog.Content>
</Dialog.Root>
