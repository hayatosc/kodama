<script module lang="ts">
  let lastAnnounced = ''
</script>

<script lang="ts">
  import Check from '@lucide/svelte/icons/check'
  import Copy from '@lucide/svelte/icons/copy'
  import { on } from 'svelte/events'
  import { cn } from '#shared/lib/utils.js'

  let {
    for: target,
    what,
    class: className,
  }: {
    for: string
    what: string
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

  async function copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text)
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

<span class={cn('inline-flex', className)}>
  <button
    type="button"
    command="--copy"
    commandfor={target}
    aria-label={`${what}を${label}`}
    data-state={status}
    class={cn(
      'inline-flex h-6 min-w-6 items-center gap-1 rounded-sm px-1.5',
      'text-xs text-muted-foreground transition-colors',
      'hover:bg-accent hover:text-foreground data-[state=failed]:text-destructive',
    )}
    {@attach listen}
  >
    {#if status === 'copied'}
      <Check class="size-3" aria-hidden="true" />
    {:else}
      <Copy class="size-3" aria-hidden="true" />
    {/if}
    {label}
  </button>
  <span role="status" class="sr-only">{announcement}</span>
</span>
