<script lang="ts">
  import Shuffle from '@lucide/svelte/icons/shuffle'
  import { tick } from 'svelte'
  import { AvatarPicker, avatarFrom } from '#entities/agent/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { issueOf } from '#shared/lib/validation.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { useAgentCreation, type AgentCreated } from '../model/creation.svelte.js'
  import { reportCreate } from '../model/lifecycle.js'
  import { DISPLAY_NAME_MAX_LENGTH, DisplayName } from '../model/name.js'

  let {
    open = $bindable(false),
    oncreated,
  }: {
    open?: boolean
    oncreated?: AgentCreated
  } = $props()

  let form: HTMLFormElement | undefined = $state()
  let draftName = $state('')
  const creation = useAgentCreation(
    () => open,
    () => (open = false),
    (agent, action) => oncreated?.(agent, action),
  )
  const saving = $derived(creation.pending !== undefined)
  let pickingAvatar = $state(false)
  let avatar = $state.raw(avatarFrom(crypto.randomUUID()))

  const displayNameError = $derived(draftName === '' ? undefined : issueOf(DisplayName, draftName))
  const canCreate = $derived(!saving && draftName !== '' && !displayNameError)

  async function resetForm(): Promise<void> {
    draftName = ''
    pickingAvatar = false
    shuffleAvatar()
    await tick()
    form?.reset()
  }

  function shuffleAvatar(): void {
    avatar = avatarFrom(crypto.randomUUID())
  }

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!canCreate) return
    const displayName = draftName.trim()
    await creation.submit(JSON.stringify([displayName, avatar]), (requestId) =>
      reportCreate({ requestId, displayName, avatar }),
    )
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content
    onclose={resetForm}
    closeLabel="新しいエージェントを閉じる"
    class="max-sm:p-4 max-sm:open:gap-4"
  >
    <Dialog.Header>
      <Dialog.Title>新しいエージェントを作成</Dialog.Title>
    </Dialog.Header>

    <form bind:this={form} class="flex flex-col gap-4" onsubmit={submit}>
      <Field.Root invalid={displayNameError !== undefined}>
        <Field.Label>名前</Field.Label>
        <Input
          name="displayName"
          placeholder="例：調査係"
          autocomplete="off"
          bind:value={draftName}
          required
          maxlength={DISPLAY_NAME_MAX_LENGTH}
          readonly={saving}
          autofocus
        />
        <Field.Error message={displayNameError} />
      </Field.Root>
      <div
        class={cn(
          'flex flex-col gap-2',
          !pickingAvatar && 'sm:flex-row-reverse sm:items-center sm:justify-end sm:gap-4',
        )}
      >
        <AvatarPicker
          label="アバター"
          bind:expanded={pickingAvatar}
          identity={avatar}
          disabled={saving}
          onpick={(choice) => (avatar = { ...avatar, ...choice })}
        >
          {#snippet actions()}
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
          {/snippet}
        </AvatarPicker>
      </div>
      <Dialog.Footer>
        <Dialog.Close type="button">{saving ? '閉じる' : 'キャンセル'}</Dialog.Close>
        <Button type="submit" disabled={!canCreate}>
          {saving ? '作成中' : '作成'}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
