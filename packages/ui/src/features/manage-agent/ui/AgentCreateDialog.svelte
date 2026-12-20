<script lang="ts">
  import { Clock, Sparkles } from '@lucide/svelte'
  import { tick } from 'svelte'
  import { AgentAvatar } from '#entities/agent/index.js'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { issueOf } from '#shared/lib/validation.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import { agentPresets } from '../api/agent-management.remote.js'
  import { reportCreate, reportCreateFromPreset } from '../model/lifecycle.js'
  import { DISPLAY_NAME_MAX_LENGTH, DisplayName, SLUG_MAX_LENGTH, Slug } from '../model/name.js'
  import { presetLook } from '../model/preset-look.js'
  import type { AgentPresetSummary, AgentSummary } from '@kodama/agents/protocol'

  let {
    open = $bindable(false),
    oncreated,
  }: {
    open?: boolean
    oncreated?: (agent: AgentSummary) => void | Promise<void>
  } = $props()

  const presetQuery = agentPresets()
  const presets = $derived(presetQuery.error ? [] : (presetQuery.current ?? []))

  let draftName = $state('')
  let draftSlug = $state('')
  let session = $state(0)
  let hoveredPresetId = $state<string | undefined>()
  let pending = $state<{ requestId: string; presetId?: string } | undefined>()
  let attempt: { key: string; requestId: string } | undefined
  const saving = $derived(pending !== undefined)

  const displayNameError = $derived(draftName === '' ? undefined : issueOf(DisplayName, draftName))
  const slugError = $derived(draftSlug.trim() === '' ? undefined : issueOf(Slug, draftSlug))
  const canCreate = $derived(
    !saving &&
      issueOf(DisplayName, draftName) === undefined &&
      (draftSlug.trim() === '' || issueOf(Slug, draftSlug) === undefined),
  )

  watch(
    () => open,
    (next) => {
      if (!next) return
      session += 1
      attempt = undefined
      hoveredPresetId = undefined
      draftName = ''
      draftSlug = ''
      void tick()
    },
  )

  async function finishCreated(created: AgentSummary, current: number): Promise<void> {
    if (session !== current) return
    open = false
    try {
      await oncreated?.(created)
    } catch (failure) {
      toast('エージェントは作成されましたが、画面を更新できませんでした', {
        description: formatFailureReason(failure),
        variant: 'destructive',
      })
    }
  }

  async function addPreset(preset: AgentPresetSummary): Promise<void> {
    if (saving) return
    const current = session
    const key = JSON.stringify(['preset', preset.id])
    const requestId = (attempt?.key === key ? attempt : undefined)?.requestId ?? crypto.randomUUID()
    attempt = { key, requestId }
    pending = { requestId, presetId: preset.id }
    try {
      const created = await reportCreateFromPreset({ requestId, presetId: preset.id })
      if (!created) return
      await finishCreated(created, current)
    } finally {
      if (pending?.requestId === requestId) pending = undefined
    }
  }

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!canCreate) return
    const current = session
    const name = draftName.trim()
    const slug = draftSlug.trim()
    const key = JSON.stringify([name, slug])
    const requestId = (attempt?.key === key ? attempt : undefined)?.requestId ?? crypto.randomUUID()
    attempt = { key, requestId }
    pending = { requestId }
    try {
      const created = await reportCreate({
        requestId,
        displayName: name,
        ...(slug === '' ? {} : { slug }),
      })
      if (!created) return
      await finishCreated(created, current)
    } finally {
      if (pending?.requestId === requestId) pending = undefined
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content closeLabel="新しいエージェントを閉じる" class="sm:max-w-lg">
    <Dialog.Header>
      <Dialog.Title>新しいエージェントを作成</Dialog.Title>
      <Dialog.Description>
        プリセットの小鳥をワンクリックでお迎えするか、名前を付けて新しく作れます。
      </Dialog.Description>
    </Dialog.Header>

    {#if presets.length > 0}
      <section aria-label="プリセットでお迎え" class="flex flex-col gap-2.5">
        <h3 class="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
          <Sparkles class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
          プリセットでお迎え
        </h3>
        <ul class="flex flex-col gap-2.5">
          {#each presets as preset (preset.id)}
            {@const look = presetLook(preset.id)}
            {@const excited = hoveredPresetId === preset.id || pending?.presetId === preset.id}
            <li
              class="flex flex-col gap-3 rounded-2xl border bg-card p-4 shadow-sm transition-[transform,box-shadow,border-color] duration-150 hover:-translate-y-0.5 hover:border-foreground/25 hover:shadow-lg"
              onmouseenter={() => (hoveredPresetId = preset.id)}
              onmouseleave={() => {
                if (hoveredPresetId === preset.id) hoveredPresetId = undefined
              }}
              onfocusin={() => (hoveredPresetId = preset.id)}
              onfocusout={() => {
                if (hoveredPresetId === preset.id) hoveredPresetId = undefined
              }}
            >
              <div class="flex items-center gap-3.5">
                <AgentAvatar
                  color={look.color}
                  pose={excited ? look.hoverPose : look.idlePose}
                  prop={excited ? null : look.prop}
                  size={56}
                  badge={false}
                />
                <div class="flex min-w-0 flex-1 flex-col gap-1">
                  <span class="text-base font-semibold tracking-tight">{preset.displayName}</span>
                  <div>
                    <Badge variant="neutral">{preset.tagline}</Badge>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  class="shrink-0 rounded-full px-3.5"
                  disabled={saving}
                  onclick={() => void addPreset(preset)}
                >
                  {pending?.presetId === preset.id ? 'お迎え中' : 'お迎えする'}
                </Button>
              </div>
              <p class="text-xs/relaxed text-muted-foreground">{preset.summary}</p>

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
                      <Clock class="mt-0.5 size-3 shrink-0" aria-hidden="true" strokeWidth={1.75} />
                      <span>{scheduleSummary}</span>
                    </li>
                  {/each}
                </ul>
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <form class="flex flex-col gap-4 border-t pt-4" onsubmit={submit}>
      <h3 class="text-xs font-semibold text-muted-foreground">カスタム作成</h3>
      <Field.Root invalid={displayNameError !== undefined}>
        <Field.Label>名前</Field.Label>
        <Input
          name="displayName"
          bind:value={draftName}
          required
          maxlength={DISPLAY_NAME_MAX_LENGTH}
          readonly={saving}
          autofocus={presets.length === 0}
        />
        <Field.Error message={displayNameError} />
      </Field.Root>
      <Field.Root invalid={slugError !== undefined}>
        <Field.Label>スラッグ</Field.Label>
        <Input name="slug" bind:value={draftSlug} maxlength={SLUG_MAX_LENGTH} readonly={saving} />
        <Field.Description>
          英小文字・数字・ハイフンで指定できます。空欄でも作成できます。
        </Field.Description>
        <Field.Error message={slugError} />
      </Field.Root>
      <Dialog.Footer>
        <Dialog.Close type="button">キャンセル</Dialog.Close>
        <Button type="submit" variant="secondary" disabled={saving || !canCreate}>
          {saving && pending?.presetId === undefined ? '作成中' : '作成'}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
