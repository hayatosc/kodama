<script lang="ts">
  import Check from '@lucide/svelte/icons/check'
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import CircleDashed from '@lucide/svelte/icons/circle-dashed'
  import { readAgain } from '#shared/api/query-refresh.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import {
    count,
    levels,
    states,
    steps,
    type ReviewDetailRead,
    type ReviewRow,
  } from '../model/review-view.js'
  import type { Snippet } from 'svelte'

  let {
    item,
    detail,
    decision,
    modelLabel,
    ondecision,
    onretry,
    state,
    progress,
  }: {
    item: ReviewRow
    detail: ReviewDetailRead | undefined
    decision: string
    modelLabel: string
    ondecision: (startedAt: string, label: string) => void
    onretry?: () => void
    state: Snippet<[ReviewRow]>
    progress: Snippet<[number, number]>
  } = $props()
  const result = $derived(item.result)
</script>

<section
  class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-6 pb-safe wrap-anywhere sm:px-8"
  aria-label="レビュー詳細"
>
  <div class="mx-auto max-w-3xl">
    <p aria-hidden="true" class="mb-1 text-sm text-muted-foreground lg:hidden">
      {item.repo}
    </p>
    <h2 class="text-xl font-semibold">{item.title}</h2>
    <p class="mt-2 text-sm text-muted-foreground">
      {modelLabel} · {item.duration}{typeof result === 'number' ? ' 経過' : ''}
    </p>
    {#if typeof result !== 'number' && 'total' in result && result.skipped}
      <p class="mt-6 text-sm">差分が大きすぎるため、今回のレビューをスキップしました。</p>
    {/if}
    {#if typeof result === 'number'}
      <h3 class="mt-8 mb-3 flex justify-between text-sm font-semibold">
        レビューの進捗<span dir="ltr">{result} / {steps.length}</span>
      </h3>
      {@render progress(result, steps.length)}
      <ol class="mt-6 space-y-5 text-sm">
        {#each steps as step, i (step)}
          <li class={cn('flex items-center gap-3', i > result && 'text-muted-foreground')}>
            {#if i < result}
              <Check class="size-4 text-live" /><span class="sr-only">完了</span>
            {:else}
              <CircleDashed
                class={cn('size-4', i === result && 'text-running motion-safe:animate-spin')}
              /><span class="sr-only">{i === result ? '実行中' : '待機中'}</span>
            {/if}
            {step}{#if i === result}
              <span class="text-xs text-running">実行中</span>
            {/if}
          </li>
        {/each}
      </ol>
    {:else if 'failed' in result}
      <p role="alert" class="mt-6 text-sm">
        レビューを完了できませんでした。GitHub Actions から再実行してください。
      </p>
    {:else if detail?.error}
      <p role="alert" class="mt-6 text-sm">指摘を読み込めませんでした。</p>
      <Button
        variant="secondary"
        onclick={() => {
          if (detail) void readAgain(detail)
        }}
      >
        再試行
      </Button>
    {:else if detail?.current === null}
      <p role="status" class="mt-6 text-sm">新しいレビューがあります。</p>
      <Button variant="secondary" onclick={onretry}>更新</Button>
    {:else if detail?.current}
      {const findings = $derived(detail.current)}
      {const done = $derived(result.total - result.open)}
      <h3 class="mt-8 mb-3 flex justify-between text-sm font-semibold">
        指摘への対応<span dir="ltr">{count(done)} / {count(result.total)} 件</span>
      </h3>
      {@render progress(done, result.total)}
      <div class="mt-4 flex flex-wrap gap-1">
        {#each ['すべて', '未対応', '修正済み', '却下'] as option (option)}
          <button
            type="button"
            aria-pressed={decision === option}
            class="rounded-lg p-2 text-sm text-muted-foreground hover:bg-accent aria-pressed:bg-muted aria-pressed:text-foreground"
            onclick={() => ondecision(item.startedAt, option)}
          >
            {option}
            {count(
              findings.filter((f) => option === 'すべて' || option === states[f.state]).length,
            )}
          </button>
        {/each}
      </div>
      <div class="mt-3 divide-y border-y">
        {#each
          findings.filter(
            (f) => decision === 'すべて' || decision === states[f.state],
          ) as finding, i (finding.id)
        }
          <details class="group py-4" open={i === 0}>
            <summary class="flex cursor-pointer list-none items-start gap-2 text-sm">
              <ChevronRight
                class="mt-0.5 size-4 shrink-0 text-muted-foreground group-open:rotate-90"
              />
              <span class="min-w-0 flex-1">
                <span class="font-semibold wrap-anywhere">
                  {finding.message.split('\n', 1)[0]}
                </span><span class="mt-1 flex flex-wrap gap-2 text-xs text-muted-foreground">
                  <span class={cn(finding.severity === 'high' && 'text-destructive')}>
                    {levels[finding.severity]}
                  </span><code dir="ltr" class="break-all">{finding.path}:{finding.line}</code>
                </span>
              </span><span class="shrink-0 text-xs/5 text-muted-foreground">
                {states[finding.state]}
              </span>
            </summary>
            {#if finding.message.includes('\n')}
              <p class="ms-6 mt-3 text-sm/6 wrap-anywhere whitespace-pre-wrap">
                {finding.message.slice(finding.message.indexOf('\n') + 1)}
              </p>
            {/if}
            {#if finding.evidence}
              <p
                class="ms-6 mt-3 rounded-lg bg-muted p-3 text-sm/6 wrap-anywhere whitespace-pre-wrap"
              >
                {finding.evidence}
              </p>
            {/if}
          </details>
        {:else}
          <p class="py-6 text-center text-sm text-muted-foreground">該当する指摘はありません</p>
        {/each}
      </div>
    {:else if result.total}
      <p role="status" class="mt-6 text-sm">指摘を読み込んでいます…</p>
    {:else if !result.skipped}
      <p class="mt-6 text-sm">指摘はありませんでした。</p>
    {/if}
  </div>
</section>
