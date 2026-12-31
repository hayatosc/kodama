<script lang="ts">
  import { goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { useInterval } from '#shared/lib/effects/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import {
    reviewFindings,
    reviewSettings,
    reviews,
    saveReviewSettings,
  } from '../api/workspace.remote.js'
  import Reviews, { type ReviewListState } from './Reviews.svelte'
  import type { AgentCatalog, ReviewSettings } from '@kodama/agents/protocol'

  let {
    list = $bindable(),
    onchat,
    catalog,
    catalogError,
    onretrycatalog,
  }: {
    list: ReviewListState
    onchat: () => void
    catalog?: AgentCatalog
    catalogError: boolean
    onretrycatalog: () => void
  } = $props()
  const runs = reviews()
  const settings = reviewSettings()
  let now = $state(new Date())
  let saving = $state(false)
  let failedSave = $state<{ settings: ReviewSettings; message: string }>()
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
  function navigate(state: App.PageState | undefined, depth = 1) {
    if (navigatingFrom === page.state) return
    navigatingFrom = page.state
    if (state) {
      void goto(resolve('/(workspace)/reviews'), {
        shallow: true,
        state,
        replace: Boolean(page.state.reviewPanel),
      }).finally(() => {
        navigatingFrom = undefined
      })
    } else history.go(-depth)
  }

  function retry() {
    if (catalogError) onretrycatalog()
    void readAgain(runs)
    void readAgain(settings)
  }

  async function save(next: ReviewSettings) {
    if (saving) return
    saving = true
    failedSave = undefined
    try {
      await saveReviewSettings(next)
    } catch (error) {
      failedSave = {
        settings: next,
        message: `設定を保存できませんでした。${formatFailureReason(error)}`,
      }
    } finally {
      saving = false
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
    disabled={saving}
    onsave={(next) => void save(next)}
    error={failed ? 'レビューを更新できませんでした。' : undefined}
    onretry={retry}
    saveError={failedSave?.message}
    retrySave={
      failedSave
        ? () => {
            if (failedSave) void save(failedSave.settings)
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
