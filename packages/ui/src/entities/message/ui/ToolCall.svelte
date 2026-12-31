<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import { useInterval } from '#shared/lib/effects/index.js'
  import { cn, variants } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Progress } from '#shared/ui/progress/index.js'
  import { formatDuration, formatElapsed, jsonTokens } from '../model/format.js'
  import CopyButton from './CopyButton.svelte'

  type Props = {
    name: string
    summary?: string
    durationMs: number
    startedAt?: number | undefined
    args: unknown
    open?: boolean
    class?: string
  } & (
    | { state: 'pending' | 'running' }
    | {
        state: 'done'
        result: string
        resultSize?: string
      }
    | {
        state: 'error'
        error: string
      }
  )

  let { open = $bindable(false), ...props }: Props = $props()

  const longAfterPx = 5 * 20 + 16

  const id = $props.id()
  const argsId = `${id}-args`
  const resultId = `${id}-result`

  const tokenVariants = variants({
    variants: {
      kind: {
        key: 'text-live',
        string: 'text-running',
        literal: 'text-destructive',
        punctuation: '',
      },
    },
  })
  const tokens = $derived.by(() => {
    let offset = 0
    return jsonTokens(props.args).map((token) => {
      const start = offset
      offset += token.text.length
      return { ...token, start }
    })
  })

  let now = $state(Date.now())
  const startedAt = $derived(props.startedAt ?? Date.now() - props.durationMs)
  const elapsedMs = $derived(
    props.state === 'running' ? Math.max(props.durationMs, now - startedAt) : props.durationMs,
  )
  const time = $derived(
    props.state === 'running' ? formatElapsed(elapsedMs) : formatDuration(elapsedMs),
  )

  useInterval(
    () => {
      now = Date.now()
    },
    () => (props.state === 'running' ? 1000 : null),
  )

  let showAll = $state(false)
  let resultHeight = $state(0)
  const long = $derived(resultHeight > longAfterPx)

  function measure(pre: HTMLPreElement): () => void {
    const observer = new ResizeObserver(() => {
      resultHeight = pre.offsetHeight
    })
    observer.observe(pre)
    return () => observer.disconnect()
  }

  const resultClipped = cn(
    'relative max-h-28 overflow-hidden',
    'after:absolute after:inset-x-0 after:bottom-0 after:h-10 after:bg-linear-to-b after:from-transparent after:to-muted',
  )
</script>

<details
  bind:open
  data-slot="tool-call"
  data-state={props.state}
  class={cn(
    'group/tool',
    props.state !== 'running' && [
      'scroll-anchored:[contain-intrinsic-size:auto_20rem_auto_2.25rem] scroll-anchored:[content-visibility:auto]',
      'scroll-anchored:[overflow-clip-margin:0.75rem]',
    ],
    props.class,
  )}
>
  <summary
    class={cn(
      '-mx-2 flex h-9 items-center gap-2 rounded-lg px-2 contain-inline-size',
      'text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
    )}
  >
    {#if props.state === 'running'}
      <span
        class="mx-1 size-2 shrink-0 rounded-full bg-running motion-safe:animate-running"
        aria-hidden="true"
      ></span>
    {:else}
      <ChevronRight
        class={cn(
          'size-4 shrink-0 group-open/tool:rotate-90',
          'motion-safe:transition-transform motion-safe:duration-150',
        )}
        aria-hidden="true"
      />
    {/if}
    <span
      class={cn(
        'min-w-0 truncate font-semibold text-foreground',
        props.state === 'error' && 'text-destructive',
      )}
    >
      {props.name}
    </span>
    {#if props.state === 'running'}
      <span class="sr-only">実行中</span>
    {:else if props.state === 'error'}
      <span class="sr-only">失敗</span>
    {/if}
    {#if props.summary}
      <span class="min-w-0 flex-1 basis-0 truncate">· {props.summary}</span>
    {/if}
    <span
      class={cn(
        'ms-auto shrink-0 font-mono text-xs tabular-nums',
        props.state === 'error' && 'text-destructive',
      )}
    >
      {props.state === 'pending' ? '実行待ち' : time}
    </span>
  </summary>
  <div class="mt-1 overflow-hidden rounded-lg border bg-card">
    <div class="flex items-center justify-between px-3 pt-1.5 text-xs text-muted-foreground">
      <span>引数</span>
      <CopyButton for={argsId} what="引数" />
    </div>
    <pre
      id={argsId}
      class="mono-sm m-0 px-3 pt-1.5 pb-2.5 wrap-anywhere whitespace-pre-wrap"
    >{#each tokens as token (token.start)}<span
          class={tokenVariants({ kind: token.kind }) || undefined}>{token.text}</span
        >{/each}</pre>
    {#if props.state === 'running'}
      <div class="border-t bg-muted text-muted-foreground">
        <p class="px-3 pt-1.5 text-xs">返信を待っています · {time}</p>
        <Progress
          aria-label="返信を待っています"
          class="mt-2.5 block h-0.5 rounded-none bg-border text-muted-foreground"
        />
      </div>
    {:else if props.state === 'error'}
      <div class="border-t bg-destructive-soft text-destructive">
        <p class="px-3 pt-1.5 text-xs">エラー</p>
        <pre class="mono-sm m-0 truncate px-3 pt-1.5 pb-2.5">{props.error}</pre>
      </div>
    {:else if props.state === 'done'}
      <div class="border-t bg-muted">
        <div class="flex items-center justify-between px-3 pt-1.5 text-xs text-muted-foreground">
          <span>結果{props.resultSize ? ` · ${props.resultSize}` : ''}</span>
          <CopyButton for={resultId} what="結果" />
        </div>
        <div class={cn(long && !showAll && resultClipped)}>
          <pre
            id={resultId}
            {@attach measure}
            class="mono-sm m-0 px-3 pt-1.5 pb-2.5 wrap-anywhere whitespace-pre-wrap text-muted-foreground"
            >{props.result}</pre>
        </div>
        {#if long}
          <div class="relative flex justify-center pb-2">
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={showAll}
              aria-controls={resultId}
              onclick={() => (showAll = !showAll)}
            >
              {showAll ? '折りたたむ' : 'すべて表示'}
            </Button>
          </div>
        {/if}
      </div>
    {/if}
  </div>
</details>
