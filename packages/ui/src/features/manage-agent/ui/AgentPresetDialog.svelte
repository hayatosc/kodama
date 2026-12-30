<script lang="ts">
  import { formatFailureReason } from '#shared/api/failure.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { held } from '#shared/lib/held.svelte.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import { Loading } from '#shared/ui/loading/index.js'
  import { agentPresets } from '../api/agent-management.remote.js'
  import { useAgentCreation, type AgentCreated } from '../model/creation.svelte.js'
  import { reportCreateFromPreset } from '../model/lifecycle.js'
  import AgentPresetCard from './AgentPresetCard.svelte'
  import type { AgentPresetSummary } from '@kodama/agents/protocol'

  let {
    open = $bindable(false),
    oncreated,
  }: {
    open?: boolean
    oncreated?: AgentCreated
  } = $props()

  const presetRead = held(() => (open ? agentPresets() : undefined), undefined)
  const presetQuery = $derived(presetRead.current)
  const presets = $derived(presetQuery?.current ?? [])

  const creation = useAgentCreation(
    () => open,
    () => (open = false),
    (agent, action) => oncreated?.(agent, action),
  )
  const saving = $derived(creation.pending !== undefined)

  async function addPreset(preset: AgentPresetSummary): Promise<void> {
    if (preset.kind !== 'working') return
    await creation.submit(preset.id, (requestId) =>
      reportCreateFromPreset({ requestId, presetId: preset.id }),
    )
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content closeLabel="プリセットから作成を閉じる" class="w-3xl max-sm:gap-4 max-sm:p-4">
    <Dialog.Header>
      <Dialog.Title tabindex={-1} autofocus>プリセットから作成</Dialog.Title>
      <Dialog.Description>役割と実行予定を確認して、小鳥を選んでください。</Dialog.Description>
    </Dialog.Header>

    {#if presetQuery?.error}
      <div
        class="flex flex-col items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm"
      >
        <p class="text-destructive">
          プリセット一覧を読み込めませんでした。{formatFailureReason(presetQuery.error)}
        </p>
        <Button variant="secondary" size="sm" onclick={() => void presetQuery?.refresh()}>
          再試行
        </Button>
      </div>
    {:else if presetQuery?.loading && presets.length === 0}
      <Loading
        label="プリセットを読み込んでいます…"
        onretry={() => presetQuery && readAgain(presetQuery)}
      />
    {:else if presets.length === 0}
      <p class="text-sm text-muted-foreground">利用できるプリセットはありません。</p>
    {:else}
      <ul
        class="relative -mx-2 flex min-h-0 scrollbar-thin flex-col gap-3 overflow-y-auto overscroll-contain px-2 py-1"
      >
        {#each presets as preset (preset.id)}
          <li>
            <AgentPresetCard {preset} pending={creation.pending === preset.id}>
              {#if preset.kind === 'dedicated'}
                <Badge variant="live" class="justify-self-end">常駐中</Badge>
              {:else}
                <Button
                  type="button"
                  class="rounded-full px-4"
                  disabled={saving}
                  onclick={() => void addPreset(preset)}
                >
                  {creation.pending === preset.id ? 'お迎え中' : 'お迎えする'}
                </Button>
              {/if}
            </AgentPresetCard>
          </li>
        {/each}
      </ul>
    {/if}
  </Dialog.Content>
</Dialog.Root>
