<script module lang="ts">
  const filters = ['進行中', '未対応', 'レビュー中', '完了', 'スキップ', '失敗'] as const
  type Filter = (typeof filters)[number]
  export type ReviewListState = { repo: string; filter: Filter; query: string; top: number }
  export function initialReviewList(filter: Filter = filters[0]): ReviewListState {
    return { repo: '', filter, query: '', top: 0 }
  }
</script>

<script lang="ts">
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import Check from '@lucide/svelte/icons/check'
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import CircleAlert from '@lucide/svelte/icons/circle-alert'
  import CircleCheck from '@lucide/svelte/icons/circle-check'
  import CircleDashed from '@lucide/svelte/icons/circle-dashed'
  import CircleDot from '@lucide/svelte/icons/circle-dot'
  import CircleMinus from '@lucide/svelte/icons/circle-minus'
  import Folder from '@lucide/svelte/icons/folder'
  import GitPullRequest from '@lucide/svelte/icons/git-pull-request'
  import Inbox from '@lucide/svelte/icons/inbox'
  import Info from '@lucide/svelte/icons/info'
  import PanelLeft from '@lucide/svelte/icons/panel-left'
  import Search from '@lucide/svelte/icons/search'
  import X from '@lucide/svelte/icons/x'
  import { untrack } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import { readAgain } from '#shared/api/query-refresh.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Drawer from '#shared/ui/drawer/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { ModeSwitch, formatRelativeTime } from '#widgets/agent-sidebar/index.js'
  import { ProfilePanel, type ProfileAgent } from '#widgets/profile-panel/index.js'
  import {
    modelFor,
    modelOptions,
    providerOptions,
  } from '../../../widgets/app-shell/model/view-models.js'
  import type {
    AgentCatalog,
    ReviewSummary,
    ReviewSettings,
    ReviewFinding,
    ReviewFindingsRequest,
    ReviewProgress,
  } from '@kodama/agents/protocol'

  let {
    runs,
    getFindings,
    now,
    catalog,
    settings,
    onsave,
    onchat,
    disabled = false,
    error,
    saveFailure,
    onretry,
    selectedKey = $bindable(),
    list = $bindable(initialReviewList()),
    panel = $bindable(),
  }: {
    runs: ReviewSummary[]
    getFindings: (key: ReviewFindingsRequest) => {
      current: ReviewFinding[] | null | undefined
      error?: unknown
      refresh: () => Promise<unknown>
    }
    now: Date
    catalog: AgentCatalog
    settings: ReviewSettings
    onsave: (settings: ReviewSettings) => void
    onchat: () => void
    disabled?: boolean
    error?: string
    saveFailure?: { message: string; retry: () => void } | undefined
    onretry?: () => void
    selectedKey?: string | undefined
    list?: ReviewListState | undefined
    panel?: App.PageState['reviewPanel']
  } = $props()
  const phases: Record<ReviewProgress['phase'], string> = {
    diff: '変更内容を取得',
    initial: '初回レビュー',
    trace: '既存の挙動への影響を調査',
    sweep: '変更ファイルを再確認',
    publish: 'GitHub に指摘を投稿',
  }
  const steps = Object.values(phases)
  const count = new Intl.NumberFormat('ja-JP').format
  const levels = { high: 'High', medium: 'Medium', low: 'Low' }
  const states = { open: '未対応', fixed: '修正済み', rejected: '却下' }
  function elapsed(start: string, end: number) {
    const seconds = Math.max(0, Math.floor((end - Date.parse(start)) / 1000))
    return seconds < 60 ? `${seconds}秒` : `${Math.floor(seconds / 60)}分${seconds % 60}秒`
  }
  const normalized = (value: string) =>
    value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ')
  const keyOf = (r: Pick<ReviewSummary, 'repo' | 'number'>) => `${r.repo} #${r.number}`
  const reviews = $derived(
    runs.map((run) => ({
      ...run,
      searchText: normalized(`${keyOf(run)} ${run.title}`),
      age: formatRelativeTime(run.updatedAt, now),
      duration: elapsed(
        run.startedAt,
        'phase' in run.result ? now.getTime() : Date.parse(run.updatedAt),
      ),
      result: 'phase' in run.result ? steps.indexOf(phases[run.result.phase]) : run.result,
    })),
  )
  type Review = (typeof reviews)[number]
  function matches({ result }: Review, filter: Filter) {
    if (typeof result === 'number') return filter === '進行中' || filter === 'レビュー中'
    if ('failed' in result) return filter === '進行中' || filter === '失敗'
    if (filter === 'スキップ') return Boolean(result.skipped)
    if (filter === '完了') return !result.skipped && !result.open
    return (filter === '進行中' || filter === '未対応') && result.open > 0
  }
  const repositories = $derived([...new Set(reviews.map((r) => r.repo))])
  const phone = new MediaQuery('(width < 64rem)', false)
  const sidebar = $derived(phone.current && panel === 'filters')
  let repositorySearch = $state('')
  const { repo, filter, query } = $derived(list)
  const selected = $derived(reviews.find((item) => keyOf(item) === selectedKey))
  const detail = $derived.by(() => {
    if (
      !selected ||
      typeof selected.result === 'number' ||
      !('total' in selected.result) ||
      !selected.result.total
    )
      return
    const { repo, number, startedAt, updatedAt } = selected
    return getFindings({ repo, number, startedAt, updatedAt })
  })
  let choice = $state<{ startedAt: string; label: string }>()
  const decision = $derived(
    choice && choice.startedAt === selected?.startedAt ? choice.label : 'すべて',
  )
  const repoTerm = $derived(normalized(repositorySearch))
  const term = $derived(normalized(query))
  const searched = $derived(term ? reviews.filter((r) => r.searchText.includes(term)) : reviews)
  const results = $derived(searched.filter((r) => !repo || r.repo === repo))
  const filtered = $derived(searched.filter((r) => matches(r, filter)))
  const byRepo = $derived(Object.groupBy(filtered, (r) => r.repo))
  const visible = $derived(repo ? (byRepo[repo] ?? []) : filtered)
  const icons = [Inbox, CircleDot, CircleDashed, CircleCheck, CircleMinus, CircleAlert]
  function navigate(nextFilter: Filter, nextRepo: string) {
    if (filter !== nextFilter || repo !== nextRepo)
      list = { filter: nextFilter, repo: nextRepo, query, top: 0 }
    if (selectedKey) selectedKey = undefined
    else if (panel) panel = undefined
  }
  const activity = $derived(
    reviews.flatMap((item) =>
      typeof item.result === 'number'
        ? [
            {
              id: keyOf(item),
              at: item.updatedAt,
              source: 'run' as const,
              active: true,
              summary: `${keyOf(item)} · ${steps[item.result]}`,
            },
          ]
        : [],
    ),
  )
  const reviewer: ProfileAgent = $derived({
    displayName: 'reviewer',
    slug: 'reviewer',
    status: activity.length ? 'running' : 'live',
    avatar: {
      color: 'teal',
      plumage: 'barnOwl',
      accessory: 'bowTie',
      pose: activity.length ? 'work' : 'idle',
    },
  })
  const models = $derived(modelOptions(catalog, settings.provider, settings))
  function modelName(run: ReviewSettings) {
    return (
      catalog.models.find((m) => m.provider === run.provider && m.modelId === run.modelId)?.name ??
      (run.provider === 'meta' && run.modelId === 'muse-ember-1.1' ? 'Muse Ember 1.1' : run.modelId)
    )
  }
  const listVisible = $derived(!selected && !sidebar)
  let trigger: HTMLButtonElement | undefined
  let listHeading = $state<HTMLHeadingElement>()
  let searchInput = $state<HTMLInputElement | null>(null)
  let filterNav = $state<HTMLElement>()
  let previousKey = untrack(() => selectedKey)
  let backButton = $state<HTMLButtonElement | null>(null)
  let filterButton = $state<HTMLButtonElement | null>(null)
  let closeButton = $state<HTMLButtonElement | null>(null)
  watch(
    () => selectedKey,
    (key) => {
      if (key === previousKey) return
      previousKey = key
      if (key) backButton?.focus({ preventScroll: true })
      else if (document.activeElement !== document.body) return
      else if (trigger?.isConnected) trigger.focus({ preventScroll: true })
      else (filterButton ?? listHeading)?.focus({ preventScroll: true })
    },
  )
  let filtering = untrack(() => sidebar)
  watch(
    () => sidebar,
    (open) => {
      if (open === filtering) return
      filtering = open
      if (filterNav?.contains(document.activeElement)) return
      const target = open ? closeButton : (filterButton ?? filterNav)
      target?.focus({ preventScroll: true })
    },
  )
</script>

{#snippet detailsButton()}
  <Button
    variant="ghost"
    size="icon"
    class="xl:hidden"
    aria-label="reviewerの詳細"
    aria-haspopup="dialog"
    onclick={() => (panel = 'profile')}
  >
    <Info />
  </Button>
{/snippet}

{#snippet progress(done: number, total: number)}
  <div aria-hidden="true" class="h-1.5 overflow-hidden rounded-full bg-muted">
    <div class="h-full rounded-full bg-live" style:width={`${(done / total) * 100}%`}></div>
  </div>
{/snippet}

{#snippet state(item: Review)}
  <span class="inline-flex shrink-0 items-center gap-1.5 text-xs">
    {#if typeof item.result === 'number'}
      <CircleDashed class="size-4 text-running motion-safe:animate-spin" />レビュー中
    {:else if 'failed' in item.result}
      <CircleAlert class="size-4 text-destructive" />失敗
    {:else if item.result.skipped}
      <CircleMinus class="size-4 text-muted-foreground" />スキップ
    {:else if item.result.open}
      <CircleDot class="size-4 text-live" />未対応 {count(item.result.open)}件
    {:else}
      <CircleCheck class="size-4 text-muted-foreground" />完了
    {/if}
  </span>
{/snippet}

<svelte:window
  onkeydown={(event) => {
    if (sidebar && event.key === 'Escape' && !event.defaultPrevented && !event.isComposing)
      panel = undefined
  }}
/>

<div
  class="flex h-dvh min-h-0 overflow-hidden bg-background ps-[env(safe-area-inset-left)] pe-[env(safe-area-inset-right)] text-foreground rtl:ps-[env(safe-area-inset-right)] rtl:pe-[env(safe-area-inset-left)]"
>
  {#if !phone.current || sidebar}
    <aside class="flex w-full shrink-0 flex-col bg-sidebar lg:w-sidebar">
      <div class="flex shrink-0 items-center gap-2 px-3 pt-3 pb-1">
        <ModeSwitch reviews onswitch={onchat} />
        {#if phone.current}
          <Button
            bind:ref={closeButton}
            variant="ghost"
            size="icon"
            aria-label="閉じる"
            onclick={() => (panel = undefined)}
          >
            <X />
          </Button>
        {/if}
      </div>
      <nav
        bind:this={filterNav}
        tabindex="-1"
        class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-3 pb-safe text-sm"
        aria-label="レビューの絞り込み"
      >
        {#each filters as option, i (option)}
          {const Icon = $derived(icons[i])}
          <button
            type="button"
            aria-pressed={filter === option}
            class="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 hover:bg-accent aria-pressed:bg-muted aria-pressed:font-semibold"
            onclick={() => navigate(option, repo)}
          >
            {#if Icon}<Icon class="size-4" />{/if}{option}<span
              class="ms-auto text-xs text-muted-foreground tabular-nums"
            >
              {count(results.filter((r) => matches(r, option)).length)}
            </span>
          </button>
        {/each}
        <h2 class="mt-6 mb-2 px-3 text-xs text-muted-foreground">リポジトリ</h2>
        {#if repositories.length > 10}
          <Input
            type="search"
            class="sticky top-0 z-10 mb-2"
            aria-label="リポジトリを検索"
            placeholder="リポジトリを検索"
            bind:value={repositorySearch}
          />
        {/if}
        {#each
          [
            '',
            ...repositories.filter((r) => !repoTerm || r.toLowerCase().includes(repoTerm)),
          ] as name (name)
        }
          <button
            type="button"
            aria-pressed={repo === name}
            class="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-start hover:bg-accent aria-pressed:bg-muted aria-pressed:font-semibold"
            onclick={() => navigate(filter, name)}
          >
            <Folder class="size-4 shrink-0 text-muted-foreground" /><span class="truncate">
              {name || 'すべてのリポジトリ'}
            </span>
            <span class="ms-auto text-xs text-muted-foreground tabular-nums">
              {count(name ? (byRepo[name]?.length ?? 0) : filtered.length)}
            </span>
          </button>
        {/each}
      </nav>
    </aside>
  {/if}
  <div class={cn('min-w-0 flex-1', sidebar ? 'hidden' : 'flex')}>
    <main class="@container flex min-w-0 flex-1 flex-col">
      {#if error}
        <div role="alert" class="flex items-center gap-2 p-3 text-sm">
          {error}<Button variant="secondary" onclick={onretry}>再試行</Button>
        </div>
      {/if}
      {#if saveFailure}
        <div role="alert" class="flex items-center gap-2 p-3 text-sm">
          {saveFailure.message}<Button variant="secondary" onclick={saveFailure.retry}>
            もう一度保存
          </Button>
        </div>
      {/if}
      {#if selected}
        {#key keyOf(selected)}
          <div class="flex min-h-0 min-w-0 flex-1 flex-col">
            <header
              class="flex min-h-14 shrink-0 items-center gap-3 border-b px-4 @max-2xs:gap-0 @max-2xs:px-0"
            >
              <Button
                bind:ref={backButton}
                variant="ghost"
                size="icon"
                aria-label="レビュー一覧に戻る"
                onclick={() => (selectedKey = undefined)}
              >
                <ArrowLeft class="rtl:rotate-180" />
              </Button>
              <div
                class="flex min-w-0 flex-1 items-center justify-between gap-3 @max-2xs:flex-col @max-2xs:gap-0"
              >
                <h1 class="flex min-w-0 gap-1 text-sm font-semibold">
                  <span class="truncate max-lg:sr-only">{selected.repo}</span><span
                    class="shrink-0"
                  >
                    #{selected.number}
                  </span>
                </h1>
                {@render state(selected)}
              </div>
              {@render detailsButton()}
            </header>
            {const item = $derived(selected)}
            {const result = $derived(item.result)}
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
                  {modelName(item)} · {item.duration}{typeof result === 'number' ? ' 経過' : ''}
                </p>
                {#if typeof result !== 'number' && 'total' in result && result.skipped}
                  <p class="mt-6 text-sm">
                    差分が大きすぎるため、今回のレビューをスキップしました。
                  </p>
                {/if}
                {#if typeof result === 'number'}
                  <h3 class="mt-8 mb-3 flex justify-between text-sm font-semibold">
                    レビューの進捗<span dir="ltr">{result} / {steps.length}</span>
                  </h3>
                  {@render progress(result, steps.length)}
                  <ol class="mt-6 space-y-5 text-sm">
                    {#each steps as step, i (step)}
                      <li
                        class={cn('flex items-center gap-3', i > result && 'text-muted-foreground')}
                      >
                        {#if i < result}
                          <Check class="size-4 text-live" /><span class="sr-only">完了</span>
                        {:else}
                          <CircleDashed
                            class={cn(
                              'size-4',
                              i === result && 'text-running motion-safe:animate-spin',
                            )}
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
                        onclick={() => (choice = { startedAt: item.startedAt, label: option })}
                      >
                        {option}
                        {count(
                          findings.filter((f) => option === 'すべて' || option === states[f.state])
                            .length,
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
                            </span><span
                              class="mt-1 flex flex-wrap gap-2 text-xs text-muted-foreground"
                            >
                              <span class={cn(finding.severity === 'high' && 'text-destructive')}>
                                {levels[finding.severity]}
                              </span><code dir="ltr" class="break-all">
                                {finding.path}:{finding.line}
                              </code>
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
                      <p class="py-6 text-center text-sm text-muted-foreground">
                        該当する指摘はありません
                      </p>
                    {/each}
                  </div>
                {:else if result.total}
                  <p role="status" class="mt-6 text-sm">指摘を読み込んでいます…</p>
                {:else if !result.skipped}
                  <p class="mt-6 text-sm">指摘はありませんでした。</p>
                {/if}
              </div>
            </section>
          </div>
        {/key}
      {/if}
      <div
        class={cn(
          'mx-auto min-h-0 w-full max-w-4xl min-w-0 flex-1 flex-col',
          selected ? 'hidden' : 'flex',
        )}
      >
        <header class="flex min-h-14 items-center gap-2 border-b px-4 @max-2xs:gap-0 @max-2xs:px-0">
          {#if phone.current}
            <Button
              variant="ghost"
              size="icon"
              bind:ref={filterButton}
              aria-label="絞り込み"
              onclick={() => (panel = 'filters')}
            >
              <PanelLeft />
            </Button><ModeSwitch reviews onswitch={onchat} />
          {/if}
          <h1
            bind:this={listHeading}
            tabindex="-1"
            class="min-w-0 truncate text-base font-semibold max-lg:sr-only"
          >
            {repo || 'すべてのリポジトリ'}
          </h1>
          {#if !phone.current}
            <span class="ms-auto shrink-0 text-sm text-muted-foreground">
              {filter} {count(visible.length)}件
            </span>
          {/if}
          {@render detailsButton()}
        </header>
        {#if phone.current && repo}
          <button
            type="button"
            class="mx-4 mt-2 flex max-w-[calc(100%-2rem)] items-center gap-1 self-start rounded-full bg-muted px-3 py-1 text-xs"
            aria-label={`${repo} の絞り込みを解除`}
            onclick={() => {
              navigate(filter, '')
              searchInput?.focus({ preventScroll: true })
            }}
          >
            <span class="truncate">{repo}</span><X aria-hidden="true" class="size-3 shrink-0" />
          </button>
        {/if}
        <search
          class="flex items-center gap-2 p-4 @max-2xs:flex-col @max-2xs:items-stretch @max-2xs:p-2"
        >
          <div class="relative min-w-0 flex-1">
            <Search
              class="pointer-events-none absolute inset-s-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            /><Input
              type="search"
              bind:ref={searchInput}
              class="ps-9"
              aria-label="レビューを検索"
              placeholder={phone.current ? 'PR を検索' : 'リポジトリ、PR 番号、タイトルで検索'}
              bind:value={
                () => query, (value) => (list = { repo, filter, query: value ?? '', top: 0 })
              }
            />
          </div>
          {#if phone.current}
            <span class="shrink-0 text-xs text-muted-foreground">
              {filter} {count(visible.length)}件
            </span>
          {/if}
        </search>
        {#key `${repo}:${filter}:${query}`}
          <ul
            class="min-h-0 flex-1 divide-y overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]"
            aria-label="レビュー一覧"
            {@attach (node) => {
              if (listVisible) node.scrollTop = untrack(() => list.top)
            }}
            onscroll={(event) => {
              if (listVisible) list.top = event.currentTarget.scrollTop
            }}
          >
            {#each visible as item (keyOf(item))}
              {const result = $derived(item.result)}
              <li>
                <button
                  type="button"
                  class="flex w-full items-center gap-3 p-4 text-start hover:bg-accent @max-2xs:flex-col @max-2xs:items-stretch @max-2xs:p-2"
                  onclick={(event) => {
                    trigger = event.currentTarget
                    choice = undefined
                    selectedKey = keyOf(item)
                  }}
                >
                  <span class="min-w-0 flex-1">
                    <span class="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <GitPullRequest class="size-3.5 shrink-0" /><span class="truncate">
                        {item.repo}
                      </span><span class="shrink-0">#{item.number}</span>
                    </span>
                    <span class="mt-1.5 block text-sm font-semibold wrap-anywhere">
                      {item.title}
                    </span>
                    <span class="mt-1 block text-xs text-muted-foreground">
                      {#if typeof result === 'number'}
                        {steps[result]} · {item.duration} 経過
                      {:else if 'failed' in result}
                        {item.age}
                      {:else if result.skipped}
                        差分が大きすぎます ·
                        {result.open ? `未対応 ${count(result.open)}件 · ` : ''}{item.age}
                      {:else}
                        {count(result.total)}件の指摘 · {item.age}
                      {/if}
                    </span>
                  </span>
                  <span class="flex w-24 shrink-0 flex-col gap-2 sm:w-32 @max-2xs:w-full">
                    {@render state(item)}
                    {#if typeof result === 'number'}
                      {@render progress(result, steps.length)}
                    {:else if 'total' in result && result.total}
                      {@render progress(result.total - result.open, result.total)}
                    {/if}
                  </span>
                  {#if !phone.current}
                    <ChevronRight class="size-4 shrink-0 text-muted-foreground" />
                  {/if}
                </button>
              </li>
            {:else}
              <li class="py-10 text-center text-sm text-muted-foreground">
                {runs.length ? '条件に合うレビューはありません' : 'レビューはまだありません'}
              </li>
            {/each}
          </ul>
        {/key}
      </div>
    </main>
    <Drawer.Panel
      bind:open={
        () => panel === 'profile',
        (open) => {
          if (!open && panel === 'profile') panel = undefined
        }
      }
      label="reviewerの詳細"
    >
      {#snippet children(sheet, close)}
        <ProfilePanel
          agent={reviewer}
          {activity}
          providers={providerOptions(catalog, settings.provider)}
          models={models.map((option) =>
            option.disabled ? { ...option, label: modelName(settings) } : option,
          )}
          {disabled}
          retrySave={close ? saveFailure?.retry : undefined}
          modelUnavailable={
            !models.some((option) => !option.disabled && option.value === settings.modelId)
          }
          bind:provider={
            () => settings.provider,
            (provider) =>
              onsave({ provider, modelId: modelFor(catalog, provider, settings.modelId) })
          }
          bind:model={() => settings.modelId, (modelId) => onsave({ ...settings, modelId })}
          fixedCapabilities={[
            'PRの差分と関連コードを読み取る',
            'CIの実行結果を確認する',
            'すべての指摘をGitHubの該当行に投稿する',
            '返信と修正コミットを照合し、未対応の指摘を追跡する',
          ]}
          {now}
          {sheet}
          {close}
          class={sheet ? 'px-4 pt-2' : close ? 'w-full border-s-0' : 'hidden shrink-0 xl:flex'}
        />
      {/snippet}
    </Drawer.Panel>
  </div>
</div>
