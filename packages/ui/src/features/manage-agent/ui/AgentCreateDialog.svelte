<script lang="ts">
  import { Clock, Sparkles } from '@lucide/svelte'
  import { tick } from 'svelte'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { issueOf } from '#shared/lib/validation.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import { agentPresets } from '../api/agent-management.remote.js'
  import { reportCreate, reportCreateFromPreset } from '../model/lifecycle.js'
  import { DISPLAY_NAME_MAX_LENGTH, DisplayName, SLUG_MAX_LENGTH, Slug } from '../model/name.js'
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
        プリセットからワンクリックで追加するか、名前を付けて新しく作成できます。
      </Dialog.Description>
    </Dialog.Header>

    {#if presets.length > 0}
      <section aria-label="プリセットから追加" class="flex flex-col gap-2.5">
        <h3 class="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
          <Sparkles class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
          プリセットから追加
        </h3>
        <ul class="flex flex-col gap-2">
          {#each presets as preset (preset.id)}
            <li
              class="flex flex-col gap-2 rounded-xl border bg-card p-3 sm:flex-row sm:items-start sm:justify-between"
            >
              <div class="flex min-w-0 flex-1 flex-col gap-1">
                <div class="text-sm font-semibold">{preset.displayName}</div>
                <p class="text-xs/relaxed text-muted-foreground">{preset.summary}</p>
                {#if preset.scheduleSummaries.length > 0}
                  <ul class="mt-0.5 flex flex-col gap-1">
                    {#each preset.scheduleSummaries as scheduleSummary (scheduleSummary)}
                      <li class="flex items-start gap-1.5 text-xs text-muted-foreground">
                        <Clock
                          class="mt-0.5 size-3 shrink-0"
                          aria-hidden="true"
                          strokeWidth={1.75}
                        />
                        <span>{scheduleSummary}</span>
                      </li>
                    {/each}
                  </ul>
                {/if}
              </div>
              <Button
                type="button"
                size="sm"
                class="shrink-0 self-end sm:self-start"
                disabled={saving}
                onclick={() => void addPreset(preset)}
              >
                {pending?.presetId === preset.id ? '追加中' : '追加'}
              </Button>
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
