<script lang="ts">
  import { joinFacts } from '#shared/lib/facts.js'
  import { cn } from '#shared/lib/utils.js'
  import { CopyButton } from '#shared/ui/button/index.js'
  import { Folded } from '#shared/ui/folded/index.js'
  import { Progress } from '#shared/ui/progress/index.js'
  import { useToolTime } from '../model/elapsed.svelte.js'
  import ToolSummary from './ToolSummary.svelte'

  type Props = {
    name: string
    summary?: string
    durationMs: number
    startedAt?: number | undefined
    /** What the tool was given, already in the words of the owner. */
    fields?: readonly { name: string; value: string; code?: boolean }[]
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
  const time = useToolTime(() => props)
  const details = $derived((props.fields ?? []).filter(({ value }) => value !== props.summary))
  const showsCode = $derived(details.some(({ code }) => code))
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
    {#if details.length}
      {#each details as field, index (index)}
        {@render value(`${id}-${index}`, field.name, field.name, field.value, field.code)}
      {/each}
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
        {@render value(
          `${id}-result`,
          joinFacts(['結果', props.resultSize]),
          '結果',
          props.result,
          showsCode,
        )}
      </div>
    {/if}
  </div>
</details>

{#snippet value(target: string, label: string, what: string, text: string, code = false)}
  <div class="flex items-center justify-between px-3 pt-1.5 text-xs text-muted-foreground">
    <span class="min-w-0 wrap-anywhere">{label}</span>
    <CopyButton compact for={target} {what} />
  </div>
  <div class="px-3 pb-2.5">
    <Folded class="max-h-[7lh] text-sm">
      <pre
        id={target}
        class={cn('m-0 wrap-anywhere whitespace-pre-wrap', code ? 'mono-sm' : 'font-sans')}
        >{text}</pre>
    </Folded>
  </div>
{/snippet}
