<script lang="ts">
  import { tick } from 'svelte'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { watch } from '#shared/lib/effects/index.js'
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

  let draftName = $state('')
  let draftSlug = $state('')
  let session = $state(0)
  let pending = $state<{ requestId: string } | undefined>()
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
    } finally {
      if (pending?.requestId === requestId) pending = undefined
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content closeLabel="新しいエージェントを閉じる">
    <Dialog.Header>
      <Dialog.Title>新しいエージェントを作成</Dialog.Title>
      <Dialog.Description>
        名前を付けて新しいエージェントを作成します。作成後、モデルやツールを設定できます。
      </Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col gap-4" onsubmit={submit}>
      <Field.Root invalid={displayNameError !== undefined}>
        <Field.Label>名前</Field.Label>
        <Input
          name="displayName"
          bind:value={draftName}
          required
          maxlength={DISPLAY_NAME_MAX_LENGTH}
          readonly={saving}
          autofocus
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
        <Button type="submit" disabled={saving || !canCreate}>
          {saving ? '作成中' : '作成'}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
