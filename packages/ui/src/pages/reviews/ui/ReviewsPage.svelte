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
  import { readAgain } from '#shared/api/query-refresh.js'
  import { useInterval } from '#shared/lib/effects/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import {
    reviewFindings,
    reviewSettings,
    reviews,
    saveReviewSettings,
  } from '../../../widgets/app-shell/api/workspace.remote.js'
  import Reviews, { type ReviewListState } from './Reviews.svelte'

  let {
    list = $bindable(),
    saveState = $bindable(),
    onchat,
    catalog,
    catalogError,
    onretrycatalog,
  }: {
    list: ReviewListState
    saveState: ReviewSaveState
    onchat: () => void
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

  let navigatingFrom: App.PageState | undefined
  afterNavigate(({ type }) => {
    if (type === 'popstate') navigatingFrom = undefined
  })
  function navigate(state: App.PageState | undefined, depth = 1) {
    const from = page.state
    if (navigatingFrom === from) return
    navigatingFrom = from
    if (state) {
      void goto(resolve('/(app)/reviews'), {
        shallow: true,
        reset: false,
        state,
        replace: Boolean(from.reviewPanel),
      }).finally(() => {
        if (navigatingFrom === from) navigatingFrom = undefined
      })
    } else history.go(-depth)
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
    bind:list
    bind:selectedKey={
      () => page.state.reviewKey,
      (key) => navigate(key ? { reviewKey: key } : undefined, page.state.reviewPanel ? 2 : 1)
    }
    bind:panel={
      () => page.state.reviewPanel,
      (panel) => navigate(panel ? { ...page.state, reviewPanel: panel } : undefined)
    }
    getFindings={reviewFindings}
    settings={settings.current}
    {catalog}
    {now}
    {onchat}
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
  <main class="flex h-dvh flex-col items-center justify-center gap-3 text-sm">
    {#if failed}
      <p role="alert">レビューを読み込めませんでした。</p>
      <Button variant="secondary" onclick={retry}>再試行</Button>
    {:else}
      <p role="status">レビューを読み込んでいます…</p>
    {/if}
    <Button variant="ghost" onclick={onchat}>チャットに戻る</Button>
  </main>
{/if}
