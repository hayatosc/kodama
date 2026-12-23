<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import { useClampedText } from '#shared/lib/clamped-text.svelte.js'
  import { useInterval } from '#shared/lib/effects/index.js'
  import { cn, variants } from '#shared/lib/utils.js'
  import { CopyButton, ExpandButton } from '#shared/ui/button/index.js'
  import { Progress } from '#shared/ui/progress/index.js'
  import { formatDuration, formatElapsed, jsonTokens } from '../model/format.js'

  type Props = {
    name: string
    summary?: string
    durationMs: number
    startedAt?: number | undefined
    args: Record<string, unknown>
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
    if (Object.keys(props.args).length === 0) return []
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

  const body = useClampedText()
  const resultFade = cn(
    'after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-10 after:bg-linear-to-b after:from-transparent after:to-muted',
  )
</script>

<details
  bind:open
  data-slot="tool-call"
  data-state={props.state}
  class={cn('group/tool @container/tool', props.class)}
>
  <summary
    class={cn(
      'flex h-9 items-center gap-2 rounded-lg contain-inline-size pointer-coarse:min-h-11',
      'text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
      '@max-md/tool:grid @max-md/tool:h-auto @max-md/tool:min-h-10 @max-md/tool:grid-cols-[1rem_minmax(0,1fr)_auto] @max-md/tool:gap-y-0 @max-md/tool:py-1',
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
      <span
        class="min-w-0 flex-1 basis-0 truncate @max-md/tool:col-span-2 @max-md/tool:col-start-2 @max-md/tool:row-start-2 @max-md/tool:text-sm"
        title={props.summary}
      >
        <span aria-hidden="true" class="@max-md/tool:hidden">·</span>
        {props.summary}
      </span>
    {/if}
    <span
      class={cn(
        'ms-auto shrink-0 font-mono text-xs tabular-nums @max-md/tool:col-start-3 @max-md/tool:row-start-1',
        props.state === 'error' && 'text-destructive',
      )}
    >
      {props.state === 'pending' ? '実行待ち' : time}
    </span>
  </summary>
  <div class="mt-1 overflow-hidden rounded-lg border bg-card">
    {#if tokens.length > 0}
      <div class="flex items-center justify-between px-3 pt-1.5 text-xs text-muted-foreground">
        <span>引数</span>
        <CopyButton compact for={argsId} what="引数" />
      </div>
      <pre
        id={argsId}
        class="mono-sm m-0 px-3 pt-1.5 pb-2.5 wrap-anywhere whitespace-pre-wrap"
      >{#each tokens as token (token.start)}<span
            class={tokenVariants({ kind: token.kind }) || undefined}>{token.text}</span
          >{/each}</pre>
    {:else if props.state === 'pending'}
      <p class="px-3 py-2 text-sm text-muted-foreground">開始を待っています</p>
    {/if}
    {#if props.state === 'running'}
      <div class="bg-muted text-muted-foreground not-first:border-t">
        <p class="px-3 pt-1.5 text-xs">実行中 · {time}</p>
        <Progress
          aria-label="返信を待っています"
          class="mt-2.5 block h-0.5 rounded-none bg-border text-muted-foreground"
        />
      </div>
    {:else if props.state === 'error'}
      <div class="bg-destructive-soft text-destructive not-first:border-t">
        <p class="px-3 pt-1.5 text-xs">エラー</p>
        <p class="px-3 pt-1.5 pb-2.5 text-sm wrap-anywhere whitespace-pre-wrap">{props.error}</p>
      </div>
    {:else if props.state === 'done'}
      <div class="bg-muted not-first:border-t">
        <div class="flex items-center justify-between px-3 pt-1.5 text-xs text-muted-foreground">
          <span>結果{props.resultSize ? ` · ${props.resultSize}` : ''}</span>
          <CopyButton compact for={resultId} what="結果" />
        </div>
        <div
          class={cn('relative px-3 pt-1.5 pb-2.5', body.clipped && !body.expanded && resultFade)}
        >
          <pre
            id={resultId}
            {@attach body.measure}
            class={cn(
              'mono-sm m-0 wrap-anywhere whitespace-pre-wrap text-muted-foreground',
              !body.expanded && 'max-h-[5lh] overflow-hidden',
            )}
            >{props.result}</pre>
        </div>
        {#if body.clipped}
          <div class="relative flex justify-center pb-2">
            <ExpandButton
              bind:expanded={body.expanded}
              expandLabel="すべて表示"
              collapseLabel="折りたたむ"
              controls={resultId}
            />
          </div>
        {/if}
      </div>
    {/if}
  </div>
</details>
