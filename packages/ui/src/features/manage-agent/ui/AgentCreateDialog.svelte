<script lang="ts">
  import Shuffle from '@lucide/svelte/icons/shuffle'
  import { AvatarPicker, avatarFrom } from '#entities/agent/index.js'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { held } from '#shared/lib/last-value.svelte.js'
  import { issueOf } from '#shared/lib/validation.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import { reportCreate } from '../model/lifecycle.js'
  import { DISPLAY_NAME_MAX_LENGTH, DisplayName, SLUG_MAX_LENGTH, Slug } from '../model/name.js'
  import type { AgentSummary } from '@kodama/agents/protocol'

  let {
    open = $bindable(false),
    oncreated,
  }: {
    open?: boolean
    oncreated?: (agent: AgentSummary) => void | Promise<void>
  } = $props()

  function blankForm(avatar = avatarFrom(crypto.randomUUID())) {
    const form = $state<{
      displayName: string
      slug: string
      avatar: typeof avatar
      attempt?: { key: string; requestId: string }
    }>({ displayName: '', slug: '', avatar })
    return form
  }

  const opened = held(() => (open ? blankForm() : undefined), blankForm(avatarFrom('')))
  const form = $derived(opened.current)
  let pending = $state<string | undefined>()
  const saving = $derived(pending !== undefined)

  const displayNameError = $derived(
    form.displayName === '' ? undefined : issueOf(DisplayName, form.displayName),
  )
  const slugError = $derived(form.slug.trim() === '' ? undefined : issueOf(Slug, form.slug))
  const canCreate = $derived(
    !saving &&
      issueOf(DisplayName, form.displayName) === undefined &&
      (form.slug.trim() === '' || issueOf(Slug, form.slug) === undefined),
  )

  function shuffleAvatar(): void {
    form.avatar = avatarFrom(crypto.randomUUID())
  }

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!canCreate) return
    const current = form
    const { avatar } = current
    const name = current.displayName.trim()
    const slug = current.slug.trim()
    const key = JSON.stringify([name, slug, avatar])
    const requestId = current.attempt?.key === key ? current.attempt.requestId : crypto.randomUUID()
    current.attempt = { key, requestId }
    pending = requestId
    try {
      const created = await reportCreate({
        requestId,
        displayName: name,
        ...(slug === '' ? {} : { slug }),
        avatar,
      })
      if (!created || form !== current) return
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
      if (pending === requestId) pending = undefined
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content closeLabel="新しいエージェントを閉じる">
    <Dialog.Header>
      <Dialog.Title>新しいエージェントを作成</Dialog.Title>
      <Dialog.Description>名前を付けて新しいエージェントを作成します。</Dialog.Description>
    </Dialog.Header>

    <form class="flex flex-col gap-4" onsubmit={submit}>
      <Field.Root invalid={displayNameError !== undefined}>
        <Field.Label>名前</Field.Label>
        <Input
          name="displayName"
          bind:value={form.displayName}
          required
          maxlength={DISPLAY_NAME_MAX_LENGTH}
          readonly={saving}
          autofocus
        />
        <Field.Error message={displayNameError} />
      </Field.Root>
      <Field.Root invalid={slugError !== undefined}>
        <Field.Label>スラッグ</Field.Label>
        <Input name="slug" bind:value={form.slug} maxlength={SLUG_MAX_LENGTH} readonly={saving} />
        <Field.Description>
          英小文字・数字・ハイフンで指定できます。空欄でも作成できます。
        </Field.Description>
        <Field.Error message={slugError} />
      </Field.Root>
      <div class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-sm font-semibold">アバター</span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={saving}
            onclick={shuffleAvatar}
          >
            <Shuffle aria-hidden="true" strokeWidth={1.75} />
            シャッフル
          </Button>
        </div>
        <AvatarPicker
          identity={form.avatar}
          disabled={saving}
          onpick={(choice) => (form.avatar = { ...form.avatar, ...choice })}
        />
      </div>
      <Dialog.Footer>
        <Dialog.Close type="button">キャンセル</Dialog.Close>
        <Button type="submit" disabled={saving || !canCreate}>
          {saving ? '作成中' : '作成'}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
