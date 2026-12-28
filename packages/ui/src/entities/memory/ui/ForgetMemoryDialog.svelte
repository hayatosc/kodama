<script lang="ts" generics="Memory extends { content: string }">
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'

  let {
    memory = $bindable(),
    open = $bindable(),
    consequence,
    onforget,
  }: {
    memory: Memory | undefined
    open: boolean
    consequence: (memory: Memory) => string
    onforget: (memory: Memory) => void
  } = $props()
</script>

<AlertDialog.Root bind:open>
  {#if memory}
    {const target = $derived(memory)}
    <AlertDialog.Content onclose={() => (memory = undefined)}>
      <AlertDialog.Header>
        <AlertDialog.Title>この記憶を削除しますか？</AlertDialog.Title>
        <AlertDialog.Description>
          <span class="line-clamp-3 wrap-anywhere">「{target.content}」</span>
          {consequence(target)}
        </AlertDialog.Description>
      </AlertDialog.Header>
      <AlertDialog.Footer>
        <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
        <AlertDialog.Action variant="destructive" onclick={() => onforget(target)}>
          削除
        </AlertDialog.Action>
      </AlertDialog.Footer>
    </AlertDialog.Content>
  {/if}
</AlertDialog.Root>
