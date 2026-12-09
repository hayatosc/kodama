<script lang="ts">
  import { ChevronRight } from '@lucide/svelte'
  import { cn, variants } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Progress } from '#shared/ui/progress/index.js'
  import { formatDuration, formatElapsed, jsonTokens } from '../model/format.js'
  import CopyButton from './CopyButton.svelte'

  type Props = {
    /** The tool's name, such as `web_search`. */
    name: string
    /** One line after the name: a count, the query, or the peer agent. */
    summary?: string
    /** Elapsed time; while running it keeps counting up from this value. */
    durationMs: number
    /** Time of the running call's start event, retained across conversation switches. */
    startedAt?: number | undefined
    /** The arguments, a JSON value. */
    args: unknown
    /** Closed by default; a failed call may start open. */
    open?: boolean
    class?: string
  } & (
    | { state: 'pending' | 'running' }
    | {
        state: 'done'
        result: string
        /** Shown after 結果, such as `4 件` or `2.4 KB`. */
        resultSize?: string
      }
    | {
        state: 'error'
        /** The tool's error as it came, on one line, such as `403 Forbidden`. */
        error: string
      }
  )

  let { open = $bindable(false), ...props }: Props = $props()

  /**
   * A result taller than five 20px lines and its 16px padding, wrapped lines included, is clipped
   * to 104px until 「すべて表示」.
   */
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
  /** The printed arguments, each token keyed by where it starts in the text. */
  const tokens = $derived.by(() => {
    let offset = 0
    return jsonTokens(props.args).map((token) => {
      const start = offset
      offset += token.text.length
      return { ...token, start }
    })
  })

  let now = $state(Date.now())
  /** When the call started, by this device's clock; follows a new durationMs from the caller. */
  const startedAt = $derived(props.startedAt ?? Date.now() - props.durationMs)
  const elapsedMs = $derived(
    props.state === 'running' ? Math.max(props.durationMs, now - startedAt) : props.durationMs,
  )
  const time = $derived(
    props.state === 'running' ? formatElapsed(elapsedMs) : formatDuration(elapsedMs),
  )

  $effect(() => {
    if (props.state !== 'running') return
    const interval = setInterval(() => {
      now = Date.now()
    }, 1000)
    return () => clearInterval(interval)
  })

  let showAll = $state(false)
  let resultHeight = $state(0)
  const long = $derived(resultHeight > longAfterPx)

  /** Follows the result's rendered height, which changes with the width it wraps at. */
  function measure(pre: HTMLPreElement): () => void {
    const observer = new ResizeObserver(() => {
      resultHeight = pre.offsetHeight
    })
    observer.observe(pre)
    return () => observer.disconnect()
  }

  /** Clips long results to five lines with a fade into the muted background. */
  const resultClipped = cn(
    'relative max-h-28 overflow-hidden',
    'after:absolute after:inset-x-0 after:bottom-0 after:h-10 after:bg-linear-to-b after:from-transparent after:to-muted',
  )
</script>

<!--
  One tool execution folded into a row, on a native <details>: the
  summary is the toggle, which screen readers announce as an expanded or collapsed button, and
  Enter or Space opens it. Open, it shows the arguments and the result. A running call shows a
  dot instead of the chevron and counts its time up; a failed one turns its name and time red and
  says so to screen readers, since color alone does not. The state comes from
  tool_execution_start, _update, and _end.
-->
<details
  bind:open
  data-slot="tool-call"
  data-state={props.state}
  class={cn('group/tool', props.class)}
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
      )}>{props.name}</span
    >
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
      )}>{props.state === 'pending' ? '実行待ち' : time}</span
    >
  </summary>
  <div class="mt-1 overflow-hidden rounded-lg border bg-card">
    <div class="flex items-center justify-between px-3 pt-1.5 text-xs text-muted-foreground">
      <span>引数</span>
      <CopyButton for={argsId} what="引数" />
    </div>
    <pre
      id={argsId}
      class="mono-sm m-0 px-3 pt-1.5 pb-2.5 wrap-anywhere whitespace-pre-wrap">{#each tokens as token (token.start)}<span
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
        <!-- Clipped to five lines with a fade into the muted section; 「すべて表示」 lifts the clip. -->
        <div class={cn(long && !showAll && resultClipped)}>
          <pre
            id={resultId}
            {@attach measure}
            class="mono-sm m-0 px-3 pt-1.5 pb-2.5 wrap-anywhere whitespace-pre-wrap text-muted-foreground">{props.result}</pre>
        </div>
        {#if long}
          <!-- Positioned so the button's focus ring paints above the fade it overlaps. -->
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
