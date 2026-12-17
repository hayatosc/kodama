<script lang="ts">
  import { ArrowUp, Square } from '@lucide/svelte'
  import { MESSAGE_CONTENT_MAX_LENGTH } from '#shared/lib/message-limit.js'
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
    /** The text being typed; bind it to keep a draft. */
    value?: string
    /** The agent this conversation is with, named in the placeholder (assistantにメッセージ). */
    agentName: string
    /** Whether the agent is running now. */
    running?: boolean
    /**
     * Inputs awaiting a boundary, in admission order; mode determines when they can run.
     */
    queue?: readonly QueuedMessage[]
    /** Enter: send now. While running, this steers the run (`whenBusy: 'steer'`). */
    onsend: (text: string) => void
    /** Tab while running (a button on phones): send to wait behind the run (`whenBusy: 'followUp'`). */
    onqueue: (text: string) => void
    /** Stop (`AgentService.cancel`): ends the run and withdraws the queue. */
    oncancel: () => void
    /** Phones have no Tab key, so the sheet offers a 「キューに追加」 button instead. */
    mobile?: boolean
    /**
     * Why the agent takes no messages now, such as 「一時停止中のため送信できません」. The input then
     * shows it instead of taking text; the conversation above stays readable.
     */
    unavailable?: string | undefined
    /**
     * Messages whose send failed, so whether the agent took them is unknown. Each is retried as the
     * same message or dropped; typing it again would send a second one.
     */
    failed?: readonly { requestId: string; text: string; sending: boolean }[]
    onretry?: (requestId: string) => void
    ondiscard?: (requestId: string) => void
    /**
     * Messages stopped before they were sent, kept while the input held another draft. Each is
     * sent as a new message, moved back into the empty input, or dropped.
     */
    unsent?: readonly { id: string; text: string }[]
    onsendunsent?: (id: string) => void
    onrestoreunsent?: (id: string) => void
    ondropunsent?: (id: string) => void
    /**
     * Focus the field when the operator switches to another agent. The first value does not,
     * so opening the screen leaves focus where it is.
     */
    focusToken?: string
    class?: string
  } = $props()

  let field: HTMLTextAreaElement | undefined
  let focusedToken = ''

  function focusField(): void {
    field?.focus({ preventScroll: true })
  }

  /**
   * Re-runs when the agent changes. The first value is recorded and not focused, so opening the
   * screen leaves focus where it is. Sending focuses the same element.
   */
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
  const tooLong = $derived(typed.length > MESSAGE_CONTENT_MAX_LENGTH)
  const maxLength = MESSAGE_CONTENT_MAX_LENGTH.toLocaleString('ja-JP')
  /** Follow-ups run in admission order, so each is numbered; a steer joins the current run. */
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

  /**
   * Enter sends and Shift+Enter breaks the line. Tab queues only while running with something
   * typed; otherwise it moves focus as usual, so the input never traps the keyboard. Nothing
   * happens while an input method is composing, so Enter can confirm Japanese text. Safari sends
   * that confirming Enter after the composition ends, with isComposing false and keyCode 229.
   */
  function onkeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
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

<!--
  The input floating at the bottom of a conversation, centered in
  the 720px column. While the agent runs, typing opens a sheet above the input that offers Tab to
  queue the message behind the run; the sheet also lists what the agent holds there, which stop
  withdraws with the run. The input grows with its lines (field-sizing; where that
  is missing it keeps one line and scrolls), and its 24px corners make a pill at one line. While
  it is empty it stays one line, so a placeholder too long for a narrow screen is cut off with an
  ellipsis rather than wrapping. The sheet also says why the agent takes no messages, which a draft
  in the input would otherwise hide, and lists the sends that failed with a retry for each, which
  waits like the send button while the agent takes no messages, and the messages stopped before
  they were sent while another draft was in the input.
-->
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
    {#if running}
      <!-- Before the input: Tab there queues a draft, so Shift+Tab is how the keyboard reaches Stop. -->
      <Button
        type="button"
        size="icon-sm"
        class="rounded-full"
        aria-label="停止"
        onclick={oncancel}
      >
        <Square class="fill-current" aria-hidden="true" />
      </Button>
    {/if}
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
  </form>
</div>
