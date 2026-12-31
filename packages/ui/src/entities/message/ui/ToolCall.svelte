<script lang="ts">
  import { useClampedText } from '#shared/lib/clamped-text.svelte.js'
  import { joinFacts } from '#shared/lib/facts.js'
  import { cn, variants } from '#shared/lib/utils.js'
  import { CopyButton, ExpandButton } from '#shared/ui/button/index.js'
  import { Progress } from '#shared/ui/progress/index.js'
  import { useToolTime } from '../model/elapsed.svelte.js'
  import { jsonTokens } from '../model/format.js'
  import ToolSummary from './ToolSummary.svelte'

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

  const time = useToolTime(() => props)

  const body = useClampedText()
  const resultFade = cn(
    'after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-10 after:bg-linear-to-b after:from-transparent after:to-muted',
  )
</script>

<details
  bind:open
  data-slot="tool-call"
  data-state={props.state}
  class={cn(
    '@container/tool',
    props.state !== 'running' && [
      'scroll-anchored:[contain-intrinsic-block-size:auto_2.25rem] scroll-anchored:[content-visibility:auto]',
      'scroll-anchored:[overflow-clip-margin:0.75rem]',
    ],
    props.class,
  )}
>
  <ToolSummary
    name={props.name}
    summary={props.summary}
    state={props.state}
    note={props.state === 'pending' ? '実行待ち' : time.current}
  />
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
        <p class="px-3 pt-1.5 text-xs">{joinFacts(['実行中', time.current])}</p>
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
          <span>{joinFacts(['結果', props.resultSize])}</span>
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
