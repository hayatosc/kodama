<script lang="ts">
  import { goto } from '$app/navigation'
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
  import Reviews from './Reviews.svelte'
  import type { AgentCatalog, ReviewSettings } from '@kodama/agents/protocol'

  let {
    onchat,
    onopencredentials,
    catalog,
    catalogError,
    onretrycatalog,
  }: {
    onchat: () => void
    onopencredentials: () => void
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

  const view = $derived(parseReviewView(page.url.searchParams))
  function show(next: ReviewView) {
    const leaving =
      view.pull && !next.pull && next.filter === view.filter && next.repo === view.repo
    if (leaving && page.state.reviewOpened) {
      history.back()
      return
    }
    const params = reviewViewParams(next)
    void goto(
      params.size === 0
        ? resolve('/(workspace)/reviews')
        : resolve(`/(workspace)/reviews?${params.toString()}`),
      {
        reset: false,
        replace: !next.pull,
        state: next.pull ? { reviewOpened: true } : {},
      },
    )
  }

  function retry() {
    if (!failed && failedSave) {
      void save(failedSave.settings)
      return
    }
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
    getFindings={reviewFindings}
    settings={settings.current}
    {catalog}
    {now}
    {view}
    onview={show}
    {onchat}
    {onopencredentials}
    disabled={saving}
    onsave={(next) => void save(next)}
    error={failed ? 'レビューを更新できませんでした。' : failedSave?.message}
    onretry={retry}
    retrySave={!failed && failedSave ? retry : undefined}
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
