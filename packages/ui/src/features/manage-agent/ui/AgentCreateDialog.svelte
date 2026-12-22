<script lang="ts">
  import { tick } from 'svelte'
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

  const displayNameError = $derived(draftName === '' ? undefined : issueOf(DisplayName, draftName))
  const canCreate = $derived(!saving && draftName !== '' && !displayNameError)

  async function resetForm(): Promise<void> {
    draftName = ''
    await tick()
    form?.reset()
  }

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!canCreate) return
    const displayName = draftName.trim()
    await creation.submit(displayName, (requestId) => reportCreate({ requestId, displayName }))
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
      <Dialog.Footer>
        <Dialog.Close type="button">{saving ? '閉じる' : 'キャンセル'}</Dialog.Close>
        <Button type="submit" disabled={!canCreate}>
          {saving ? '作成中' : '作成'}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
