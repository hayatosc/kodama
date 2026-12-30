<script lang="ts">
  import ArrowUp from '@lucide/svelte/icons/arrow-up'
  import FileText from '@lucide/svelte/icons/file-text'
  import Paperclip from '@lucide/svelte/icons/paperclip'
  import Square from '@lucide/svelte/icons/square'
  import X from '@lucide/svelte/icons/x'
  import { tick } from 'svelte'
  import * as v from 'valibot'
  import { MESSAGE_CONTENT_MAX_LENGTH, MessageContent } from '#shared/config/message-limit.js'
  import { focusableWhileScrolling } from '#shared/lib/scroll-focus.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as KeyboardKey from '#shared/ui/keyboard-key/index.js'
  import { attachmentError, type DraftFile } from '../model/attachments.js'
  import type { QueuedMessage } from '../model/queue.js'
  import type { Attachment } from 'svelte/attachments'

  let {
    value = $bindable(''),
    attachments = $bindable([]),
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
    onreselect,
    ondiscard,
    unsent = [],
    onsendunsent,
    onrestoreunsent,
    ondropunsent,
    focusToken = '',
    class: className,
  }: {
    value?: string
    attachments?: DraftFile[]
    agentName: string
    running?: boolean
    queue?: readonly QueuedMessage[]
    onsend: (text: string, attachments: DraftFile[]) => void
    onqueue: (text: string, attachments: DraftFile[]) => void
    oncancel: () => void
    mobile?: boolean
    unavailable?: string | undefined
    failed?: readonly {
      requestId: string
      text: string
      sending: boolean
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

  let picker: HTMLInputElement
  let recoveryPicker = $state<HTMLInputElement>()
  let recoveryId: string | undefined
  let fileError = $state<{ token: string; message: string }>()
  const error = $derived(fileError?.token === focusToken ? fileError.message : undefined)

  function addFiles(files: FileList): void {
    const next = [
      ...attachments,
      ...Array.from(files, (file) => ({ file, filename: file.name, size: file.size })),
    ]
    const message = attachmentError(next)
    fileError = message ? { token: focusToken, message } : undefined
    if (!message) attachments = next
    focusField()
  }

  function onpaste(event: ClipboardEvent): void {
    const data = event.clipboardData
    if (!data?.files.length) return
    event.preventDefault()
    const text = data.getData('text/plain')
    if (text && field) {
      field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end')
      value = field.value
    }
    addFiles(data.files)
  }

  function preview(file: File): Attachment<HTMLImageElement> {
    return (image) => {
      const url = URL.createObjectURL(file)
      image.src = url
      return () => URL.revokeObjectURL(url)
    }
  }

  const typed = $derived(value.trim())
  const hasContent = $derived(typed !== '' || attachments.length > 0)
  const tooLong = $derived(typed !== '' && !v.is(MessageContent, typed))
  const maxLength = MESSAGE_CONTENT_MAX_LENGTH.toLocaleString('ja-JP')
  function followUpNumber(item: QueuedMessage): number {
    return queue.filter((each) => each.mode !== 'steer').indexOf(item) + 1
  }
  const canSend = $derived(hasContent && !tooLong && unavailable === undefined)
  const canQueue = $derived(running && canSend)
  const queueOpen = $derived(queue.length > 0 || canQueue)
  const placeholder = $derived(unavailable ?? `${agentName}にメッセージ`)

  function send(queue = false): void {
    if (!canSend || (queue && !canQueue)) return
    if (queue) onqueue(typed, attachments)
    else onsend(typed, attachments)
    value = ''
    attachments = []
    fileError = undefined
    focusField()
  }

  function onkeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    } else if (event.key === 'Tab' && !event.shiftKey && canQueue && !mobile) {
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
      {#if attachments.length}
        <ul class="flex flex-wrap gap-1.5" aria-label="添付ファイル">
          {#each attachments as item (item)}
            <li class="flex min-w-0 items-center gap-1.5 rounded-xl bg-muted ps-2 text-sm">
              {#if
                'file' in item && ['image/png', 'image/jpeg', 'image/webp'].includes(item.file.type)
              }
                <img {@attach preview(item.file)} alt="" class="size-8 rounded-md object-cover" />
              {:else}
                <FileText class="size-4 shrink-0" aria-hidden="true" />
              {/if}
              <span class="truncate" title={item.filename}>{item.filename}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                class="rounded-full"
                aria-label={`${item.filename}を取り消す`}
                onclick={() => {
                  attachments = attachments.filter((file) => file !== item)
                  fileError = undefined
                  focusField()
                }}
              >
                <X aria-hidden="true" />
              </Button>
            </li>
          {/each}
        </ul>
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
        <p role="status" class="px-2 pt-0.5 text-xs text-muted-foreground">{unavailable}</p>
      {/if}
      {#if failed.length > 0}
        <section aria-label="送信に失敗したメッセージ" class="flex flex-col gap-0.5">
          <p class="px-2 pt-0.5 pb-1 text-xs text-destructive">送信に失敗しました</p>
          <input
            hidden
            type="file"
            bind:this={recoveryPicker}
            onchange={({ currentTarget }) => {
              const file = currentTarget.files?.[0]
              if (file && recoveryId) onreselect?.(recoveryId, file)
              currentTarget.value = ''
            }}
          />
          <ul class="flex flex-col gap-0.5">
            {#each failed as item (item.requestId)}
              <li class="flex min-h-8 items-center gap-2 rounded-md px-2 text-sm">
                <span class="min-w-0 flex-1 truncate">
                  {item.text}
                  {#if item.missing}
                    <span class="block truncate text-xs text-muted-foreground">
                      {item.missing}を再選択してください
                    </span>
                  {/if}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  class="h-7 rounded-full px-3 shadow-none"
                  disabled={item.sending || unavailable !== undefined}
                  onclick={() => {
                    if (!item.missing) return onretry?.(item.requestId)
                    recoveryId = item.requestId
                    recoveryPicker?.click()
                  }}
                >
                  {item.missing ? 'ファイルを再選択' : item.sending ? '再送中' : '再送'}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  class="h-7 rounded-full px-3"
                  disabled={item.sending}
                  onclick={() => ondiscard?.(item.requestId)}
                >
                  破棄
                </Button>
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
                  onclick={() => onsendunsent?.(item.id)}
                >
                  送る
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  class="h-7 rounded-full px-3"
                  disabled={hasContent}
                  title={hasContent ? '入力欄を空にすると戻せます' : undefined}
                  onclick={() => onrestoreunsent?.(item.id)}
                >
                  入力欄に戻す
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  class="h-7 rounded-full px-3"
                  onclick={() => ondropunsent?.(item.id)}
                >
                  破棄
                </Button>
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
                <li class="flex h-8 items-center gap-2 rounded-md px-2 text-sm">
                  <span class="shrink-0 font-mono text-xs text-muted-foreground">
                    {item.mode === 'steer' ? '割り込み' : followUpNumber(item)}
                  </span>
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
      title="ファイルを添付（入力欄への貼り付けもできます）"
      disabled={unavailable !== undefined}
      onclick={() => picker.click()}
    >
      <Paperclip aria-hidden="true" />
    </Button>
    <textarea
      {onpaste}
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
        variant="destructive"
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
