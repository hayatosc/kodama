<script lang="ts">
  import ArrowUp from '@lucide/svelte/icons/arrow-up'
  import Paperclip from '@lucide/svelte/icons/paperclip'
  import Square from '@lucide/svelte/icons/square'
  import { tick } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import * as v from 'valibot'
  import { MESSAGE_CONTENT_MAX_LENGTH, MessageContent } from '#shared/config/message-limit.js'
  import { focusableWhileScrolling } from '#shared/lib/scroll-focus.js'
  import { isSendKey } from '#shared/lib/send-key.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as KeyboardKey from '#shared/ui/keyboard-key/index.js'
  import {
    attachmentError,
    checkPhotos,
    withoutFiles,
    type DraftFile,
  } from '../model/attachments.js'
  import { createFileDrop, pasteFiles } from '../model/file-drop.svelte.js'
  import AttachmentChips from './AttachmentChips.svelte'
  import PendingMessage from './PendingMessage.svelte'
  import RecoverableMessages from './RecoverableMessages.svelte'
  import type { QueuedMessage } from '../model/queue.js'
  import type { Attachment } from 'svelte/attachments'

  let {
    value = $bindable(''),
    attachments = $bindable([]),
    agentName,
    running = false,
    starting = false,
    queue = [],
    onsend,
    onqueue,
    oncancel,
    mobile = false,
    unavailable,
    recovery,
    failed = [],
    onretry,
    onreselect,
    ondiscard,
    unsent = [],
    onsendunsent,
    onrestoreunsent,
    ondropunsent,
    focusToken = '',
    focusFirst = false,
    class: className,
  }: {
    value?: string
    attachments?: DraftFile[]
    agentName: string
    running?: boolean
    starting?: boolean
    queue?: readonly QueuedMessage[]
    onsend: (text: string, attachments: DraftFile[]) => void
    onqueue: (text: string, attachments: DraftFile[]) => void
    oncancel: () => void
    mobile?: boolean
    unavailable?: string | undefined
    /** What makes the agent take messages again. */
    recovery?: { label: string; run: () => Promise<void> } | undefined
    failed?: readonly {
      id: string
      text: string
      sending: boolean
      failure?: string | undefined
      missing?: string | undefined
    }[]
    onreselect?: (requestId: string, file: File) => void
    onretry?: (requestId: string) => void
    ondiscard?: (requestId: string) => void
    unsent?: readonly { id: string; text: string }[]
    onsendunsent?: (id: string) => void
    onrestoreunsent?: (id: string) => void
    ondropunsent?: (id: string) => void
    focusToken?: string
    focusFirst?: boolean
    class?: string
  } = $props()

  let field: HTMLTextAreaElement | undefined
  let focusedToken = ''

  export function focusField(): void {
    field?.focus({ preventScroll: true })
  }

  function focusAgent(token: string, blocked: string | undefined): Attachment<HTMLTextAreaElement> {
    return (node) => {
      field = node
      const moved = focusedToken === '' ? focusFirst : focusedToken !== token
      if (token && blocked === undefined && moved) node.focus({ preventScroll: true })
      if (token) focusedToken = token
      return () => {
        if (field === node) field = undefined
      }
    }
  }

  const touch = new MediaQuery('(pointer: coarse)', false)
  const showQueueButton = $derived(mobile || touch.current)
  const id = $props.id()
  const hintId = `${id}-hint`

  let picker: HTMLInputElement
  let fileError = $state<{ token: string; message: string }>()
  const error = $derived(fileError?.token === focusToken ? fileError.message : undefined)

  const drop = createFileDrop(() => unavailable === undefined, addFiles)

  function addFiles(files: FileList): void {
    const next = [
      ...attachments,
      ...Array.from(files, (file) => ({ file, filename: file.name, size: file.size })),
    ]
    const message = attachmentError(next)
    fileError = message ? { token: focusToken, message } : undefined
    if (!message) {
      attachments = next
      const token = focusToken
      void checkPhotos(Array.from(files), (refused, reason) => {
        if (token !== focusToken) return
        attachments = withoutFiles(attachments, refused)
        fileError = { token, message: reason }
      })
    }
    focusField()
  }

  const typed = $derived(value.trim())
  const hasContent = $derived(typed !== '' || attachments.length > 0)
  const tooLong = $derived(typed !== '' && !v.is(MessageContent, typed))
  const maxLength = MESSAGE_CONTENT_MAX_LENGTH.toLocaleString('ja-JP')
  function followUpNumber(item: QueuedMessage): number {
    return queue.filter((each) => each.mode !== 'steer').indexOf(item) + 1
  }
  const canSend = $derived(hasContent && !tooLong && unavailable === undefined)
  const canQueue = $derived((running || starting) && canSend)
  const queueOpen = $derived(queue.length > 0 || canQueue)
  const label = $derived(`${agentName}にメッセージ`)

  function send(queue = false): void {
    if (!canSend || (queue && !canQueue)) return
    if (queue) onqueue(typed, attachments)
    else onsend(typed, attachments)
    value = ''
    attachments = []
    fileError = undefined
    focusField()
  }

  let recovering = $state(false)
  async function recover(run: () => Promise<void>): Promise<void> {
    const token = focusToken
    recovering = true
    try {
      await run()
    } finally {
      recovering = false
    }
    await tick()
    if (token === focusToken && unavailable === undefined) focusField()
  }

  function onkeydown(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }): void {
    if (isSendKey(event, touch.current)) {
      event.preventDefault()
      if (canSend) event.currentTarget.form?.requestSubmit()
    } else if (
      event.key === 'Tab' &&
      !event.shiftKey &&
      !event.isComposing &&
      canQueue &&
      !showQueueButton
    ) {
      event.preventDefault()
      send(true)
    }
  }

  const sheetOpen = $derived(
    error ||
      attachments.length > 0 ||
      tooLong ||
      queueOpen ||
      failed.length > 0 ||
      unsent.length > 0 ||
      unavailable !== undefined,
  )

  const sheet = cn(
    '@container relative z-0 mx-5 -mb-px flex max-h-[35dvh] scrollbar-thin flex-col gap-2 overflow-y-auto overscroll-contain p-1.5 pointer-coarse:max-h-[40dvh]',
    'rounded-t-xl border border-b-0 bg-card',
  )

  const promptInput = cn(
    'max-h-[min(8lh,28dvh)] min-h-8 min-w-0 flex-1 resize-none scrollbar-thin self-center bg-transparent px-2 py-1 text-base/6 outline-none',
    'field-sizing-content placeholder:text-muted-foreground pointer-coarse:min-h-10 pointer-coarse:px-3 pointer-coarse:py-2',
    'placeholder-shown:field-sizing-fixed placeholder-shown:h-8 placeholder-shown:truncate',
  )
</script>

<svelte:window ondragover={drop.ondragover} ondragleave={drop.ondragleave} ondrop={drop.ondrop} />

<div data-slot="composer" class={cn('mx-auto w-full max-w-composer', className)}>
  {#if sheetOpen}
    <div
      role="group"
      aria-label="送信前のメッセージ"
      class={sheet}
      {@attach focusableWhileScrolling}
    >
      {#if attachments.length}
        <AttachmentChips
          files={attachments}
          onremove={(item) => {
            attachments = attachments.filter((file) => file !== item)
            fileError = undefined
            focusField()
          }}
        />
      {/if}
      {#if error}
        <p role="alert" class="px-2 text-xs text-destructive">{error}</p>
      {/if}
      {#if tooLong}
        <p id={`${id}-length`} role="status" class="px-2 pt-0.5 text-xs text-destructive">
          送信するにはメッセージを{maxLength}文字以内に短くしてください。
        </p>
      {/if}
      {#if unavailable !== undefined}
        <div class="flex items-center justify-between gap-2 ps-2">
          <p id={`${id}-unavailable`} role="status" class="py-0.5 text-xs text-muted-foreground">
            {unavailable}
          </p>
          {#if recovery}
            {const { label, run } = $derived(recovery)}
            <Button
              size="sm"
              variant="secondary"
              disabled={recovering}
              onclick={() => void recover(run)}
            >
              {label}
            </Button>
          {/if}
        </div>
      {/if}
      <RecoverableMessages
        kind="failed"
        messages={failed}
        {onreselect}
        disabled={unavailable !== undefined}
        onsend={onretry}
        {ondiscard}
      />
      <RecoverableMessages
        kind="unsent"
        messages={unsent}
        disabled={unavailable !== undefined}
        onsend={onsendunsent}
        ondiscard={ondropunsent}
        hasDraft={typed !== ''}
        onrestore={(id) => {
          onrestoreunsent?.(id)
          focusField()
        }}
      />
      {#if queueOpen}
        <div role="group" aria-label="キュー" class="flex flex-col gap-0.5">
          <div
            class="flex min-h-6 items-center gap-3 px-2 pt-0.5 pb-1 text-xs text-muted-foreground"
          >
            {#if queue.length > 0}
              <span class="shrink-0 whitespace-nowrap">キュー {queue.length}</span>
            {/if}
            {#if canQueue && showQueueButton}
              <Button
                variant="secondary"
                size="sm"
                class={cn('min-h-7 px-3 shadow-none', queue.length > 0 && 'ms-auto')}
                onclick={() => send(true)}
              >
                キューに追加
              </Button>
            {:else if canQueue}
              <span id={hintId} class={cn(queue.length > 0 && 'ms-auto')}>
                <KeyboardKey.Root>Tab</KeyboardKey.Root> でキューに追加
              </span>
            {/if}
          </div>
          {#if queue.length > 0}
            <ol class="flex flex-col gap-0.5">
              {#each queue as item (item.submissionId)}
                <PendingMessage
                  text={item.text}
                  position={item.mode === 'steer' ? '割り込み' : followUpNumber(item)}
                />
              {/each}
            </ol>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
  <form
    class={cn(
      'relative z-10 flex items-end gap-1 p-2 pointer-coarse:p-1',
      'rounded-3xl border bg-background shadow-lg transition-colors focus-within:border-input',
      drop.dragging && 'border-dashed border-ring',
    )}
    onsubmit={(event) => {
      event.preventDefault()
      send()
    }}
  >
    <input
      type="file"
      multiple
      hidden
      bind:this={picker}
      onchange={() => {
        if (picker.files?.length) addFiles(picker.files)
        picker.value = ''
      }}
    />
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      class="rounded-full"
      aria-label="ファイルを添付"
      title="ファイルを添付（貼り付けやドラッグ＆ドロップもできます）"
      disabled={unavailable !== undefined}
      onclick={() => picker.click()}
    >
      <Paperclip aria-hidden="true" />
    </Button>
    <textarea
      onpaste={(event) => pasteFiles(event, addFiles)}
      {@attach focusAgent(focusToken, unavailable)}
      bind:value
      rows="1"
      enterkeyhint={touch.current ? 'enter' : 'send'}
      placeholder={unavailable ? '閲覧のみ' : drop.dragging ? 'ここにドロップして添付' : label}
      data-agent-name={agentName}
      aria-label={label}
      aria-invalid={tooLong}
      aria-describedby={
        unavailable
          ? `${id}-unavailable`
          : tooLong
            ? `${id}-length`
            : canQueue && !showQueueButton
              ? hintId
              : undefined
      }
      disabled={unavailable !== undefined}
      class={promptInput}
      {onkeydown}
    ></textarea>
    {#if !running || hasContent}
      <Button
        type="submit"
        size="icon-sm"
        class="rounded-full"
        aria-label="送信"
        disabled={!canSend}
        onmousedown={(event) => event.preventDefault()}
      >
        <ArrowUp aria-hidden="true" />
      </Button>
    {/if}
    {#if running}
      <Button
        type="button"
        size="icon-sm"
        class="rounded-full"
        variant="secondary"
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
