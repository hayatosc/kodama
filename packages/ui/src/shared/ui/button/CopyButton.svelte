<script module lang="ts">
  let lastAnnounced = ''
</script>

<script lang="ts">
  import Check from '@lucide/svelte/icons/check'
  import Copy from '@lucide/svelte/icons/copy'
  import { on } from 'svelte/events'
  import { cn } from '#shared/lib/utils.js'
  import Button from './Button.svelte'

  let {
    for: target,
    text,
    markdown,
    what,
    compact = false,
    class: className,
  }: (
    | { for: string; text?: never; markdown?: never }
    | { for?: never; text: string; markdown?: never }
    | { for?: never; text?: never; markdown: string }
  ) & {
    what: string
    compact?: boolean
    class?: string
  } = $props()

  const feedbackMs = 1400

  let status = $state<'idle' | 'copied' | 'failed'>('idle')
  let announcement = $state('')
  let timer: ReturnType<typeof setTimeout> | undefined

  const label = $derived(
    status === 'copied'
      ? 'コピーしました'
      : status === 'failed'
        ? 'コピーできませんでした'
        : 'コピー',
  )

  function listen(button: HTMLButtonElement): () => void {
    function oncommand(event: Event): void {
      if (!(event instanceof CommandEvent) || event.source !== button) return
      if (!(event.target instanceof HTMLElement)) return
      void copy(event.target.innerText)
    }
    const stop = on(document, 'command', oncommand, { capture: true })
    return () => {
      stop()
      clearTimeout(timer)
    }
  }

  async function copy(content: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(content)
      report('copied')
    } catch {
      report('failed')
    }
  }

  async function copyFormatted(content: string): Promise<void> {
    const copied = import('#shared/lib/streamdown/copy.js').then(({ copyOfMarkdown }) =>
      copyOfMarkdown(content),
    )
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': copied.then(({ html }) => new Blob([html], { type: 'text/html' })),
          'text/plain': copied.then(({ text: plain }) => new Blob([plain], { type: 'text/plain' })),
        }),
      ])
      report('copied')
    } catch {
      report('failed')
    }
  }

  function report(result: 'copied' | 'failed'): void {
    clearTimeout(timer)
    status = result
    let message =
      result === 'copied' ? `${what}をコピーしました` : `${what}をコピーできませんでした`
    if (message === lastAnnounced) message += ' '
    lastAnnounced = message
    announcement = ''
    requestAnimationFrame(() => {
      announcement = message
    })
    timer = setTimeout(() => {
      status = 'idle'
      announcement = ''
    }, feedbackMs)
  }
</script>

<span class={cn('inline-flex shrink-0', className)}>
  <Button
    size="sm"
    variant="ghost"
    command={target === undefined ? undefined : '--copy'}
    commandfor={target}
    onclick={() => {
      if (text !== undefined) void copy(text)
      if (markdown !== undefined) void copyFormatted(markdown)
    }}
    aria-label={`${what}を${label}`}
    data-state={status}
    class={cn(
      'gap-1 data-[state=failed]:text-destructive',
      compact &&
        'h-6 min-w-6 rounded-sm px-1.5 text-xs font-normal text-muted-foreground hover:text-foreground',
    )}
    {@attach listen}
  >
    {#if status === 'copied'}
      <Check class="size-3" aria-hidden="true" />
    {:else}
      <Copy class="size-3" aria-hidden="true" />
    {/if}
    {#if !compact && status === 'idle'}{what}を{/if}{label}
  </Button>
  <span role="status" class="sr-only">{announcement}</span>
</span>
