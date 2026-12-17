<script lang="ts">
  import { ArrowUp, Square } from '@lucide/svelte'
  import { tick } from 'svelte'
  import * as v from 'valibot'
  import { MESSAGE_CONTENT_MAX_LENGTH, MessageContent } from '#shared/config/message-limit.js'
  import { focusableWhileScrolling } from '#shared/lib/scroll-focus.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as KeyboardKey from '#shared/ui/keyboard-key/index.js'
  import type { QueuedMessage } from '../model/queue.js'
  import type { Attachment } from 'svelte/attachments'

  let {
    value = $bindable(''),
    agentName,
    running = false,
    queue = [],
    onsend,
    onqueue,
    oncancel,
    mobile = false,
    unavailable,
    failed = [],
    onretry,
    ondiscard,
    unsent = [],
    onsendunsent,
    onrestoreunsent,
    ondropunsent,
    focusToken = '',
    class: className,
  }: {
    value?: string
    agentName: string
    running?: boolean
    queue?: readonly QueuedMessage[]
    onsend: (text: string) => void
    onqueue: (text: string) => void
    oncancel: () => void
    mobile?: boolean
    unavailable?: string | undefined
    failed?: readonly { requestId: string; text: string; sending: boolean }[]
    onretry?: (requestId: string) => void
    ondiscard?: (requestId: string) => void
    unsent?: readonly { id: string; text: string }[]
    onsendunsent?: (id: string) => void
    onrestoreunsent?: (id: string) => void
    ondropunsent?: (id: string) => void
    focusToken?: string
    class?: string
  } = $props()

  let field: HTMLTextAreaElement | undefined
  let stopButton: HTMLElement | null = $state(null)
  let focusedToken = ''

  function focusField(): void {
    field?.focus({ preventScroll: true })
  }

  function focusAgent(token: string, blocked: string | undefined): Attachment<HTMLTextAreaElement> {
    return (node) => {
      field = node
      if (token && blocked === undefined && focusedToken !== '' && focusedToken !== token)
        node.focus({ preventScroll: true })
      if (token) focusedToken = token
      return () => {
        if (field === node) field = undefined
      }
    }
  }

  const id = $props.id()
  const hintId = `${id}-hint`

  const typed = $derived(value.trim())
  const tooLong = $derived(typed !== '' && !v.is(MessageContent, typed))
  const maxLength = MESSAGE_CONTENT_MAX_LENGTH.toLocaleString('ja-JP')
  function followUpNumber(item: QueuedMessage): number {
    return queue.filter((each) => each.mode !== 'steer').indexOf(item) + 1
  }
  const canQueue = $derived(running && typed !== '' && !tooLong && unavailable === undefined)
  const queueOpen = $derived(queue.length > 0 || canQueue)
  const placeholder = $derived(unavailable ?? `${agentName}にメッセージ`)

  function send(): void {
    if (!typed || tooLong || unavailable !== undefined) return
    onsend(typed)
    value = ''
    focusField()
  }

  function addToQueue(): void {
    if (!canQueue) return
    onqueue(typed)
    value = ''
    focusField()
  }

  function onkeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    } else if (event.key === 'Tab' && event.shiftKey && running) {
      event.preventDefault()
      stopButton?.focus({ preventScroll: true })
    } else if (event.key === 'Tab' && !event.shiftKey && canQueue && !mobile) {
      event.preventDefault()
      addToQueue()
    }
  }

  const sheetOpen = $derived(
    tooLong || queueOpen || failed.length > 0 || unsent.length > 0 || unavailable !== undefined,
  )

  const sheet = cn(
    'relative z-0 mx-5 -mb-px flex max-h-[35dvh] flex-col gap-2 overflow-y-auto overscroll-contain px-1.5 pt-1.5 pb-2',
    'rounded-t-xl border border-b-0 bg-card',
  )

  const promptInput = cn(
    'max-h-[8lh] min-w-0 flex-1 resize-none self-center bg-transparent px-2 py-1 text-base/6 outline-none',
    'field-sizing-content placeholder:text-muted-foreground',
    'placeholder-shown:field-sizing-fixed placeholder-shown:h-8 placeholder-shown:truncate',
  )
</script>

<div data-slot="composer" class={cn('mx-auto w-full max-w-composer', className)}>
  {#if sheetOpen}
    <div
      role="group"
      aria-label="送信前のメッセージ"
      class={sheet}
      {@attach focusableWhileScrolling}
    >
      {#if tooLong}
        <p id={`${id}-length`} role="status" class="px-2 pt-0.5 text-xs text-destructive">
          送信するにはメッセージを{maxLength}文字以内に短くしてください。
        </p>
      {/if}
      {#if unavailable !== undefined}
        <p role="status" class="px-2 pt-0.5 text-xs text-muted-foreground">{unavailable}</p>
      {/if}
      {#if failed.length > 0}
        <section aria-label="送信に失敗したメッセージ" class="flex flex-col gap-0.5">
          <p class="px-2 pt-0.5 pb-1 text-xs text-destructive">送信に失敗しました</p>
          <ul class="flex flex-col gap-0.5">
            {#each failed as item (item.requestId)}
              <li class="flex h-8 items-center gap-2 rounded-md px-2 text-sm">
                <span class="min-w-0 flex-1 truncate">{item.text}</span>
                <Button
                  variant="secondary"
                  size="sm"
                  class="h-7 rounded-full px-3 shadow-none"
                  disabled={item.sending || unavailable !== undefined}
                  onclick={() => onretry?.(item.requestId)}
                  >{item.sending ? '再送中' : '再送'}</Button
                >
                <Button
                  variant="ghost"
                  size="sm"
                  class="h-7 rounded-full px-3"
                  disabled={item.sending}
                  onclick={() => ondiscard?.(item.requestId)}>破棄</Button
                >
              </li>
            {/each}
          </ul>
        </section>
      {/if}
      {#if unsent.length > 0}
        <section aria-label="未送信のメッセージ" class="flex flex-col gap-0.5">
          <p class="px-2 pt-0.5 pb-1 text-xs text-muted-foreground">未送信のメッセージ</p>
          <ul class="flex flex-col gap-0.5">
            {#each unsent as item (item.id)}
              <li class="flex h-8 items-center gap-2 rounded-md px-2 text-sm">
                <span class="min-w-0 flex-1 truncate">{item.text}</span>
                <Button
                  variant="secondary"
                  size="sm"
                  class="h-7 rounded-full px-3 shadow-none"
                  disabled={unavailable !== undefined}
                  onclick={() => onsendunsent?.(item.id)}>送る</Button
                >
                <Button
                  variant="ghost"
                  size="sm"
                  class="h-7 rounded-full px-3"
                  disabled={typed !== ''}
                  title={typed === '' ? undefined : '入力欄を空にすると戻せます'}
                  onclick={() => onrestoreunsent?.(item.id)}>入力欄に戻す</Button
                >
                <Button
                  variant="ghost"
                  size="sm"
                  class="h-7 rounded-full px-3"
                  onclick={() => ondropunsent?.(item.id)}>破棄</Button
                >
              </li>
            {/each}
          </ul>
        </section>
      {/if}
      {#if queueOpen}
        <div role="group" aria-label="キュー" class="flex flex-col gap-0.5">
          <div
            class="flex min-h-6 items-center gap-3 px-2 pt-0.5 pb-1 text-xs text-muted-foreground"
          >
            {#if queue.length > 0}
              <span class="shrink-0 whitespace-nowrap">キュー {queue.length}</span>
            {/if}
            {#if canQueue && mobile}
              <Button
                variant="secondary"
                size="sm"
                class={cn('h-7 rounded-full px-3 shadow-none', queue.length > 0 && 'ms-auto')}
                onclick={addToQueue}>キューに追加</Button
              >
            {:else if canQueue}
              <span id={hintId} class={cn(queue.length > 0 && 'ms-auto')}
                ><KeyboardKey.Root>Tab</KeyboardKey.Root> でキューに追加</span
              >
            {/if}
          </div>
          {#if queue.length > 0}
            <ol class="flex flex-col gap-0.5">
              {#each queue as item (item.submissionId)}
                <li class="flex h-8 items-center gap-2 rounded-md px-2 text-sm">
                  <span class="shrink-0 font-mono text-xs text-muted-foreground"
                    >{item.mode === 'steer' ? '割り込み' : followUpNumber(item)}</span
                  >
                  <span class="min-w-0 flex-1 truncate">{item.text}</span>
                </li>
              {/each}
            </ol>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
  <form
    class={cn(
      'relative z-10 flex items-end gap-1 p-2',
      'rounded-3xl border bg-background shadow-lg transition-colors focus-within:border-input',
    )}
    onsubmit={(event) => {
      event.preventDefault()
      send()
    }}
  >
    <textarea
      {@attach focusAgent(focusToken, unavailable)}
      bind:value
      rows="1"
      enterkeyhint="send"
      {placeholder}
      data-agent-name={agentName}
      aria-label={placeholder}
      aria-invalid={tooLong}
      aria-describedby={tooLong ? `${id}-length` : canQueue && !mobile ? hintId : undefined}
      disabled={unavailable !== undefined}
      class={promptInput}
      {onkeydown}></textarea>
    {#if !running || typed}
      <Button
        type="submit"
        size="icon-sm"
        class="rounded-full"
        aria-label="送信"
        disabled={!typed || tooLong || unavailable !== undefined}
        onmousedown={(event) => event.preventDefault()}
      >
        <ArrowUp aria-hidden="true" />
      </Button>
    {/if}
    {#if running}
      <Button
        bind:ref={stopButton}
        type="button"
        size="icon-sm"
        class="rounded-full"
        aria-label="停止"
        onclick={() => {
          oncancel()
          void tick().then(() => focusField())
        }}
      >
        <Square class="fill-current" aria-hidden="true" />
      </Button>
    {/if}
  </form>
</div>
