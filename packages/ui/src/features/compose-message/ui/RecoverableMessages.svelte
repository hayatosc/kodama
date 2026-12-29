<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import PendingMessage from './PendingMessage.svelte'

  let {
    kind,
    messages,
    disabled,
    onsend,
    ondiscard,
    hasDraft,
    onrestore,
    onreselect,
  }: {
    kind: 'failed' | 'unsent'
    messages: readonly {
      id: string
      text: string
      sending?: boolean
      failure?: string | undefined
      missing?: string | undefined
    }[]
    disabled: boolean
    onsend: ((id: string) => void) | undefined
    ondiscard: ((id: string) => void) | undefined
    onreselect?: ((id: string, file: File) => void) | undefined
    hasDraft?: boolean
    onrestore?: (id: string) => void
  } = $props()

  let picker = $state<HTMLInputElement>()
  let recoveryId: string | undefined
  const failed = $derived(kind === 'failed')
</script>

{#if messages.length > 0}
  <section
    aria-label={failed ? '送信に失敗したメッセージ' : '未送信のメッセージ'}
    class="flex flex-col gap-0.5"
  >
    <p class={cn('px-2 pb-1 text-xs', failed ? 'text-destructive' : 'text-muted-foreground')}>
      {failed ? '送信に失敗しました' : '未送信のメッセージ'}
    </p>
    {#if onreselect}
      <input
        hidden
        type="file"
        bind:this={picker}
        onchange={(event) => {
          const file = event.currentTarget.files?.[0]
          if (file && recoveryId) onreselect?.(recoveryId, file)
          event.currentTarget.value = ''
        }}
      />
    {/if}
    <ul class="flex flex-col gap-0.5">
      {#each messages as item (item.id)}
        <PendingMessage
          text={item.missing ? `${item.text}\n${item.missing}を再選択してください` : item.text}
          problem={item.sending ? undefined : item.failure}
        >
          <Button
            variant="secondary"
            size="sm"
            class="rounded-full shadow-none"
            disabled={disabled || item.sending === true}
            onclick={() => {
              if (!item.missing) return onsend?.(item.id)
              recoveryId = item.id
              picker?.click()
            }}
          >
            {item.missing ? 'ファイルを再選択' : item.sending ? '再送中' : failed ? '再送' : '送る'}
          </Button>
          {#if onrestore}
            <Button
              variant="ghost"
              size="sm"
              class="rounded-full"
              disabled={hasDraft}
              title={hasDraft ? '入力欄を空にすると戻せます' : undefined}
              onclick={() => onrestore?.(item.id)}
            >
              入力欄に戻す
            </Button>
          {/if}
          <Button
            variant="ghost"
            size="sm"
            class="rounded-full"
            disabled={item.sending}
            onclick={() => ondiscard?.(item.id)}
          >
            破棄
          </Button>
        </PendingMessage>
      {/each}
    </ul>
  </section>
{/if}
