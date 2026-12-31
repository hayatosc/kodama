<script module lang="ts">
  import type { AgentCatalog, ReviewSettings } from '@kodama/agents/protocol'
  export type ReviewSaveState = {
    saving: boolean
    failure?: { settings: ReviewSettings; message: string }
  }
</script>

<script lang="ts">
  import { afterNavigate, goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { useInterval } from '#shared/lib/effects/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import { Loading } from '#shared/ui/loading/index.js'
  import { ModeSwitch } from '#widgets/agent-sidebar/index.js'
  import {
    reviewFindings,
    reviewSettings,
    reviews,
    saveReviewSettings,
  } from '../api/workspace.remote.js'
  import { parseReviewView, reviewViewParams, type ReviewView } from '../model/review-view.js'
  import Reviews, { type ReviewListState } from './Reviews.svelte'

  let {
    list = $bindable(),
    saveState = $bindable(),
    onchat,
    onopencredentials,
    catalog,
    catalogError,
    onretrycatalog,
  }: {
    list: ReviewListState
    saveState: ReviewSaveState
    onchat: () => void
    onopencredentials: () => void
    catalog?: AgentCatalog
    catalogError: boolean
    onretrycatalog: () => void
  } = $props()
  const runs = reviews()
  const settings = reviewSettings()
  let now = $state(new Date())
  const failure = $derived(saveState.failure)
  const failed = $derived(Boolean(runs.error || settings.error || catalogError))
  const active = $derived(runs.current?.some((run) => 'phase' in run.result))
  useInterval(
    () => {
      if (document.hidden) return
      now = new Date()
      if (!runs.loading) void readAgain(runs)
    },
    () => (active ? 5000 : 30000),
  )

  const view = $derived(parseReviewView(page.url.searchParams))

  let navigatingFrom: App.PageState | undefined
  afterNavigate(({ type }) => {
    if (type === 'popstate') navigatingFrom = undefined
  })
  function back(steps: number) {
    if (navigatingFrom === page.state) return
    navigatingFrom = page.state
    history.go(-steps)
  }
  function show(next: ReviewView, state: App.PageState, replace: boolean) {
    const from = page.state
    if (navigatingFrom === from) return
    navigatingFrom = from
    const params = reviewViewParams(next)
    void goto(
      params.size === 0
        ? resolve('/(workspace)/reviews')
        : resolve(`/(workspace)/reviews?${params.toString()}`),
      { reset: false, state, replace },
    ).finally(() => {
      if (navigatingFrom === from) navigatingFrom = undefined
    })
  }

  function changeList(next: ReviewListState) {
    list = next
    if (next.filter !== view.filter || next.repo !== view.repo)
      show({ filter: next.filter, repo: next.repo }, {}, true)
  }
  function select(pull: string | undefined) {
    const { reviewOpened, reviewPanel } = page.state
    if (pull) show({ ...view, pull }, { reviewOpened: true }, Boolean(reviewPanel))
    else if (reviewOpened) back(reviewPanel ? 2 : 1)
    else show({ filter: view.filter, repo: view.repo }, {}, true)
  }
  function openPanel(reviewPanel: App.PageState['reviewPanel']) {
    if (reviewPanel) show(view, { ...page.state, reviewPanel }, Boolean(page.state.reviewPanel))
    else back(1)
  }

  function retry() {
    if (catalogError) onretrycatalog()
    void readAgain(runs)
    void readAgain(settings)
  }

  async function save(next: ReviewSettings) {
    if (saveState.saving) return
    saveState = { saving: true }
    try {
      await saveReviewSettings(next)
      saveState = { saving: false }
    } catch (error) {
      saveState = {
        saving: false,
        failure: {
          settings: next,
          message: `設定を保存できませんでした。${formatFailureReason(error)}`,
        },
      }
    }
  }
</script>

{#if settings.current && runs.current && catalog}
  <Reviews
    runs={runs.current}
    bind:list={() => ({ ...list, filter: view.filter, repo: view.repo }), changeList}
    bind:selectedKey={() => view.pull, select}
    bind:panel={() => page.state.reviewPanel, openPanel}
    getFindings={reviewFindings}
    settings={settings.current}
    {catalog}
    {now}
    {onchat}
    {onopencredentials}
    disabled={saveState.saving}
    onsave={(next) => void save(next)}
    error={failed ? 'レビューを更新できませんでした。' : undefined}
    onretry={retry}
    saveFailure={
      failure
        ? {
            message: failure.message,
            retry: () => {
              if (failure) void save(failure.settings)
            },
          }
        : undefined
    }
  />
{:else}
  <div class="flex h-dvh overflow-hidden bg-background safe-frame">
    <aside class="hidden w-sidebar shrink-0 bg-sidebar px-3 pt-3 lg:block">
      <div class="flex"><ModeSwitch reviews onswitch={onchat} /></div>
    </aside>
    <main class="flex min-w-0 flex-1 flex-col" aria-label="レビュー">
      <header class="flex min-h-14 items-center border-b px-4 lg:hidden">
        <ModeSwitch reviews onswitch={onchat} />
      </header>
      <div class="mx-auto w-full max-w-4xl p-4">
        {#if failed}
          <Callout.Root variant="destructive">
            <Callout.Title>レビューを読み込めませんでした</Callout.Title>
            <Callout.Description>
              {formatFailureReason(runs.error ?? settings.error ?? 'service_unavailable')}
            </Callout.Description>
            <div class="col-start-2 mt-2">
              <Button size="sm" variant="secondary" onclick={retry}>再読み込み</Button>
            </div>
          </Callout.Root>
        {:else}
          <Loading label="レビューを読み込んでいます…" onretry={retry} />
        {/if}
      </div>
    </main>
  </div>
{/if}
