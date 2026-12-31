<script lang="ts">
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import Check from '@lucide/svelte/icons/check'
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import CircleAlert from '@lucide/svelte/icons/circle-alert'
  import CircleCheck from '@lucide/svelte/icons/circle-check'
  import CircleDashed from '@lucide/svelte/icons/circle-dashed'
  import CircleDot from '@lucide/svelte/icons/circle-dot'
  import Folder from '@lucide/svelte/icons/folder'
  import GitPullRequest from '@lucide/svelte/icons/git-pull-request'
  import Inbox from '@lucide/svelte/icons/inbox'
  import Info from '@lucide/svelte/icons/info'
  import PanelLeft from '@lucide/svelte/icons/panel-left'
  import SquareArrowOutUpRight from '@lucide/svelte/icons/square-arrow-out-up-right'
  import X from '@lucide/svelte/icons/x'
  import { tick } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import { formatElapsed, loadStreamdown, Prose } from '#entities/message/index.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { joinFacts } from '#shared/lib/facts.js'
  import { searchKey } from '#shared/lib/search.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button, buttonVariants } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import { Progress } from '#shared/ui/progress/index.js'
  import { SearchInput } from '#shared/ui/search-input/index.js'
  import { ModeSwitch, formatRelativeTime } from '#widgets/agent-sidebar/index.js'
  import { ProfilePanel, type ProfileAgent } from '#widgets/profile-panel/index.js'
  import { modelFor, modelOptions, providerOptions } from '../model/connect.js'
  import { REVIEW_FILTERS, type ReviewView } from '../model/review-view.js'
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
    onopencredentials,
    disabled = false,
    error,
    onretry,
    retrySave,
    view,
    onview,
    showDetails = false,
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
    onopencredentials: () => void
    disabled?: boolean
    error?: string
    onretry?: () => void
    retrySave?: (() => void) | undefined
    view: ReviewView
    onview: (view: ReviewView) => void
    showDetails?: boolean
  } = $props()
  const phases: Record<ReviewProgress['phase'], string> = {
    diff: '変更内容を取得',
    initial: '初回レビュー',
    trace: '既存の挙動への影響を調査',
    sweep: '変更ファイルを再確認',
    publish: 'GitHub に指摘を投稿',
  }
  const steps = Object.values(phases)
  const levels = { high: '重要度 高', medium: '重要度 中', low: '重要度 低' }
  const states = { open: '未対応', fixed: '修正済み', rejected: '却下' }
  const reviews = $derived(
    runs.map((run) => ({
      ...run,
      age: formatRelativeTime(run.updatedAt, now),
      duration: formatElapsed(
        ('phase' in run.result ? now.getTime() : Date.parse(run.updatedAt)) -
          Date.parse(run.startedAt),
      ),
      result: 'phase' in run.result ? steps.indexOf(phases[run.result.phase]) : run.result,
    })),
  )
  type Review = (typeof reviews)[number]
  const keyOf = (r: Review) => `${r.repo} #${r.number}`
  const status = (r: Review) =>
    typeof r.result === 'number'
      ? 'レビュー中'
      : 'failed' in r.result
        ? '失敗'
        : r.result.open
          ? '未対応'
          : '完了'
  const filters = Object.values(REVIEW_FILTERS)
  const matches = (item: Review, filter: string) =>
    filter === '進行中' ? status(item) !== '完了' : status(item) === filter
  const repositories = $derived([...new Set(reviews.map((r) => r.repo))])
  const phone = new MediaQuery('(width < 64rem)', false)
  const wide = new MediaQuery('(width >= 80rem)', true)
  let sidebar = $state(false)
  let detailsOpen = $derived(showDetails)
  let repositorySearch = $state('')
  const repo = $derived(view.repo)
  let query = $state('')
  const filter = $derived(view.filter)
  const selectedKey = $derived(view.pull)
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
  let decision = $state('すべて')
  const term = $derived(searchKey(query))
  const searched = $derived(
    reviews.filter((r) => searchKey(`${keyOf(r)} ${r.title}`).includes(term)),
  )
  const results = $derived(searched.filter((r) => !repo || r.repo === repo))
  const filtered = $derived(searched.filter((r) => matches(r, filter)))
  const byRepo = $derived(Object.groupBy(filtered, (r) => r.repo))
  const visible = $derived(repo ? (byRepo[repo] ?? []) : filtered)
  const icons = [Inbox, CircleDot, CircleDashed, CircleCheck, CircleAlert]
  function navigate(nextFilter: ReviewView['filter'], nextRepo: string) {
    onview({ filter: nextFilter, repo: nextRepo })
    sidebar = false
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
              summary: joinFacts([keyOf(item), steps[item.result]]),
            },
          ]
        : [],
    ),
  )
  const reviewer: ProfileAgent = $derived({
    agentId: 'reviewer',
    displayName: 'reviewer',
    status: activity.length ? 'running' : 'live',
    avatar: {
      color: 'teal',
      plumage: 'barnOwl',
      accessory: 'bowTie',
      pose: activity.length ? 'work' : 'idle',
    },
  })
  const models = $derived(modelOptions(catalog, settings.provider, settings))
  const modelUnavailable = $derived(
    !models.some((option) => !option.disabled && option.value === settings.modelId),
  )
  const connected = $derived(catalog.models.length > 0)
  let panel: ProfilePanel | undefined = $state()
  function modelName(run: ReviewSettings) {
    return (
      catalog.models.find((m) => m.provider === run.provider && m.modelId === run.modelId)?.name ??
      (run.provider === 'meta' && run.modelId === 'muse-ember-1.1' ? 'Muse Ember 1.1' : run.modelId)
    )
  }
  let trigger: HTMLButtonElement | undefined
  watch(
    () => selected === undefined,
    (listed) => {
      if (listed) void tick().then(() => trigger?.focus({ preventScroll: true }))
    },
  )
</script>

{#snippet detailsButton()}
  <Button
    variant="ghost"
    size="icon"
    class="xl:hidden"
    aria-label="reviewer の詳細"
    aria-haspopup="dialog"
    onclick={() => (detailsOpen = true)}
  >
    <Info />
  </Button>
{/snippet}

{#snippet pullName(item: Review)}
  <span class="truncate" title={item.repo}>{item.repo}</span>
  <span class="shrink-0 whitespace-pre">{` #${item.number}`}</span>
{/snippet}

{#snippet withCode(text: string)}
  {#each text.split(/`([^`]+)`/u) as part, index (index)}
    {#if index % 2}<code class="font-mono font-normal">{part}</code>{:else}{part}{/if}
  {/each}
{/snippet}

{#snippet markdown(content: string)}
  <Prose class="text-sm/6">
    {#await loadStreamdown()}
      <p class="whitespace-pre-wrap">{content}</p>
    {:then Streamdown}
      <Streamdown {content} />
    {:catch}
      <p class="whitespace-pre-wrap">{content}</p>
    {/await}
  </Prose>
{/snippet}

{#snippet progress(done: number, total: number)}
  <Progress aria-hidden="true" value={done} max={total} />
{/snippet}

{#snippet state(item: Review)}
  <span class="inline-flex shrink-0 items-center gap-1.5 text-xs">
    {#if typeof item.result === 'number'}
      <CircleDashed class="size-4 text-running motion-safe:animate-spin" />レビュー中
    {:else if 'failed' in item.result}
      <CircleAlert class="size-4 text-destructive" />失敗
    {:else if item.result.open}
      <CircleDot class="size-4 text-live" />未対応 {item.result.open}件
    {:else}
      <CircleCheck class="size-4 text-muted-foreground" />完了
    {/if}
  </span>
{/snippet}

<div class="flex h-dvh overflow-hidden bg-background safe-frame text-foreground">
  {#if !phone.current || sidebar}
    <aside class="flex w-full shrink-0 flex-col bg-sidebar lg:w-sidebar">
      <div class="flex shrink-0 items-center gap-2 px-3 pt-3 pb-1">
        <ModeSwitch reviews onswitch={onchat} />
        {#if phone.current}
          <Button variant="ghost" size="icon" aria-label="閉じる" onclick={() => (sidebar = false)}>
            <X />
          </Button>
        {/if}
      </div>
      <nav class="flex min-h-0 flex-1 flex-col p-3 text-sm" aria-label="レビューの絞り込み">
        {#each filters as option, i (option)}
          {const Icon = $derived(icons[i])}
          <button
            type="button"
            aria-pressed={filter === option}
            class="flex items-center gap-3 rounded-lg px-3 py-2.5 hover:bg-accent aria-pressed:bg-muted aria-pressed:font-semibold"
            onclick={() => navigate(option, repo)}
          >
            {#if Icon}<Icon class="size-4" />{/if}{option}<span
              class="ms-auto text-xs text-muted-foreground tabular-nums"
            >
              {results.filter((r) => matches(r, option)).length}
            </span>
          </button>
        {/each}
        <h2 class="mt-6 mb-2 px-3 text-xs text-muted-foreground">リポジトリ</h2>
        {#if repositories.length > 10}
          <div class="mb-2">
            <SearchInput label="リポジトリを検索" bind:value={repositorySearch} />
          </div>
        {/if}
        <div class="min-h-0 flex-1 overflow-y-auto">
          {#each
            [
              '',
              ...repositories.filter((r) => searchKey(r).includes(searchKey(repositorySearch))),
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
                {name ? (byRepo[name]?.length ?? 0) : filtered.length}
              </span>
            </button>
          {/each}
        </div>
      </nav>
    </aside>
  {/if}
  {#if !phone.current || !sidebar}
    <main class="flex min-w-0 flex-1 flex-col">
      {#if error}
        <div role="alert" class="flex items-center gap-2 p-3 text-sm">
          {error}<Button variant="secondary" onclick={onretry}>再試行</Button>
        </div>
      {/if}
      {#if selected}
        {#key keyOf(selected)}
          <div class="flex min-w-0 flex-1 flex-col">
            <header class="flex min-h-14 items-center gap-3 border-b px-4">
              <Button
                variant="ghost"
                size="icon"
                aria-label="レビュー一覧に戻る"
                onclick={() => onview({ filter, repo })}
              >
                <ArrowLeft />
              </Button>
              <h1 class="flex min-w-0 flex-1 text-sm font-semibold">
                {@render pullName(selected)}
              </h1>
              {#if !phone.current}{@render state(selected)}{/if}
              <a
                href={`https://github.com/${selected.repo}/pull/${selected.number}`}
                target="_blank"
                rel="external noopener noreferrer"
                aria-label="GitHub で開く"
                class={buttonVariants({ variant: 'ghost', size: 'sm' })}
              >
                <SquareArrowOutUpRight class="size-4" aria-hidden="true" strokeWidth={1.75} />
                <span class="max-sm:hidden">GitHub で開く</span>
              </a>
              {@render detailsButton()}
            </header>
            {const item = $derived(selected)}
            {const result = $derived(item.result)}
            <section
              class="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8"
              aria-label="レビュー詳細"
            >
              <div class="mx-auto max-w-3xl">
                <h2 class="text-xl font-semibold">{item.title}</h2>
                <p class="mt-2 text-sm text-muted-foreground">
                  {joinFacts([
                    modelName(item),
                    `${item.duration}${typeof result === 'number' ? ' 経過' : ''}`,
                  ])}
                </p>
                {#if typeof result === 'number'}
                  <h3 class="mt-8 mb-3 flex justify-between text-sm font-semibold">
                    レビューの進捗<span>{result} / {steps.length}</span>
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
                  <a
                    href={`https://github.com/${item.repo}/actions`}
                    target="_blank"
                    rel="external noopener noreferrer"
                    class={buttonVariants({ variant: 'secondary', size: 'sm', class: 'mt-3' })}
                  >
                    GitHub Actions を開く
                  </a>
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
                    指摘への対応<span>{done} / {result.total} 件</span>
                  </h3>
                  {@render progress(done, result.total)}
                  <div class="mt-4 flex flex-wrap gap-1">
                    {#each ['すべて', '未対応', '修正済み', '却下'] as option (option)}
                      <button
                        type="button"
                        aria-pressed={decision === option}
                        class="rounded-lg p-2 text-sm text-muted-foreground hover:bg-accent aria-pressed:bg-muted aria-pressed:text-foreground"
                        onclick={() => (decision = option)}
                      >
                        {option}
                        {
                          findings.filter((f) => option === 'すべて' || option === states[f.state])
                            .length
                        }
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
                              {@render withCode(finding.message.split('\n', 1)[0] ?? '')}
                            </span><span
                              class="mt-1 flex flex-wrap gap-2 text-xs text-muted-foreground"
                            >
                              <span class={cn(finding.severity === 'high' && 'text-destructive')}>
                                {levels[finding.severity]}
                              </span><code class="break-all">{finding.path}:{finding.line}</code>
                            </span>
                          </span><span class="shrink-0 text-xs/5 text-muted-foreground">
                            {states[finding.state]}
                          </span>
                        </summary>
                        {#if finding.message.includes('\n')}
                          <div class="ms-6 mt-3">
                            {@render markdown(
                              finding.message.slice(finding.message.indexOf('\n') + 1),
                            )}
                          </div>
                        {/if}
                        {#if finding.evidence}
                          <div class="ms-6 mt-3 rounded-lg bg-muted p-3">
                            {@render markdown(finding.evidence)}
                          </div>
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
                {:else}
                  <p class="mt-6 text-sm">指摘はありませんでした。</p>
                {/if}
              </div>
            </section>
          </div>
        {/key}
      {/if}
      <div
        class={cn('mx-auto min-h-0 w-full max-w-4xl flex-1 flex-col', selected ? 'hidden' : 'flex')}
      >
        <header class="flex min-h-14 items-center gap-2 border-b px-4">
          {#if phone.current}
            <Button
              variant="ghost"
              size="icon"
              aria-label="絞り込み"
              onclick={() => (sidebar = true)}
            >
              <PanelLeft />
            </Button><ModeSwitch reviews onswitch={onchat} />
          {:else}
            <h1 class="min-w-0 truncate text-base font-semibold">
              {repo || 'すべてのリポジトリ'}
            </h1>
          {/if}
          {#if !phone.current}
            <span class="ms-auto shrink-0 text-sm text-muted-foreground">
              {filter} {visible.length}件
            </span>
          {/if}
          {@render detailsButton()}
        </header>
        {#if phone.current && repo}
          <button
            type="button"
            class="mx-4 mt-2 flex items-center gap-1 self-start rounded-full bg-muted px-3 py-1 text-xs"
            onclick={() => onview({ filter, repo: '' })}
          >
            {repo}<X class="size-3" />
          </button>
        {/if}
        {#if modelUnavailable && !(connected && wide.current)}
          <Callout.Root class="mx-4 mt-4 w-auto">
            <Callout.Title>{modelName(settings)} は現在選べません</Callout.Title>
            <Callout.Description>
              {connected
                ? '別のモデルを選ぶまで、新しいレビューは失敗します。'
                : 'プロバイダーを接続するまで、新しいレビューは失敗します。'}
            </Callout.Description>
            <div class="col-start-2 mt-2">
              <Button
                size="sm"
                variant="secondary"
                {disabled}
                onclick={() => (connected ? void panel?.chooseModel() : onopencredentials())}
              >
                {connected ? 'モデルを変更' : '認証情報を登録'}
              </Button>
            </div>
          </Callout.Root>
        {/if}
        <search class="flex items-center gap-2 p-4">
          <div class="min-w-40 flex-1">
            <SearchInput
              label="レビューを検索"
              placeholder={phone.current ? 'PR を検索' : 'リポジトリ、PR 番号、タイトルで検索'}
              bind:value={query}
            />
          </div>
          {#if phone.current}
            <span class="shrink-0 text-xs text-muted-foreground">{filter} {visible.length}件</span>
          {/if}
        </search>
        {#key `${repo}:${filter}:${query}`}
          <ul class="min-h-0 flex-1 divide-y overflow-y-auto" aria-label="レビュー一覧">
            {#each visible as item (keyOf(item))}
              {const result = $derived(item.result)}
              <li>
                <button
                  type="button"
                  class="flex w-full items-center gap-3 p-4 text-start hover:bg-accent"
                  onclick={(event) => {
                    trigger = event.currentTarget
                    onview({ filter, repo, pull: keyOf(item) })
                    decision = 'すべて'
                  }}
                >
                  <span class="min-w-0 flex-1">
                    <span class="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <GitPullRequest class="size-3.5 shrink-0" />{@render pullName(item)}
                    </span>
                    <span class="mt-1.5 block text-sm font-semibold wrap-anywhere">
                      {item.title}
                    </span>
                    <span class="mt-1 block text-xs text-muted-foreground">
                      {typeof result === 'number'
                        ? joinFacts([steps[result], `${item.duration} 経過`])
                        : 'failed' in result
                          ? item.age
                          : joinFacts([`${result.total}件の指摘`, item.age])}
                    </span>
                  </span>
                  <span class="flex w-24 shrink-0 flex-col gap-2 sm:w-32">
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
    <ProfilePanel
      bind:this={panel}
      agent={reviewer}
      {activity}
      providers={providerOptions(catalog, settings.provider)}
      models={models.map((option) =>
        option.disabled ? { ...option, label: modelName(settings) } : option,
      )}
      {disabled}
      retrySave={wide.current ? undefined : retrySave}
      modelUnavailable={modelUnavailable && connected}
      bind:provider={
        () => settings.provider,
        (provider) => onsave({ provider, modelId: modelFor(catalog, provider, settings.modelId) })
      }
      bind:model={() => settings.modelId, (modelId) => onsave({ ...settings, modelId })}
      fixedCapabilities={[
        'PRの差分と関連コードを読み取る',
        'CIの実行結果を確認する',
        'すべての指摘をGitHubの該当行に投稿する',
        '返信と修正コミットを照合し、未対応の指摘を追跡する',
      ]}
      {now}
      bind:open={detailsOpen}
      presentation={phone.current ? 'sheet' : wide.current ? 'inline' : 'drawer'}
      class={wide.current ? 'shrink-0' : undefined}
    />
  {/if}
</div>
