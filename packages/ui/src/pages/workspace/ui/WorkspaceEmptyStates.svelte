<script lang="ts">
  import Bird from '@lucide/svelte/icons/bird'
  import SearchX from '@lucide/svelte/icons/search-x'
  import Unplug from '@lucide/svelte/icons/unplug'
  import { Button } from '#shared/ui/button/index.js'
  import * as Empty from '#shared/ui/empty/index.js'
  import { Skeleton } from '#shared/ui/skeleton/index.js'

  let {
    mode,
    missingProviders,
    seedError = false,
    creatingFirst = false,
    onretryregistry,
    onretryseed,
    oncreatefirst,
    onopencredentials,
    mainMissing,
    onopenmain,
  }: {
    mode: 'connection-error' | 'onboarding' | 'choose-main' | 'agent-not-found' | 'loading'
    missingProviders?: readonly string[]
    seedError?: boolean
    creatingFirst?: boolean
    onretryregistry: () => void
    onretryseed: () => void
    oncreatefirst: () => void
    onopencredentials: () => void
    mainMissing?: boolean
    onopenmain?: () => void
  } = $props()

  const ready = $derived(missingProviders?.length === 0)
</script>

{#if mode === 'connection-error'}
  <main class="grid min-h-dvh place-items-center p-6">
    <Empty.Root class="max-w-md">
      <Empty.Media><Unplug strokeWidth={1.75} aria-hidden="true" /></Empty.Media>
      <Empty.Title>エージェントに接続できません</Empty.Title>
      <Empty.Description>
        しばらく待ってから再試行してください。改善しない場合は管理者に連絡してください。
      </Empty.Description>
      <Empty.Content>
        <Button size="sm" variant="secondary" onclick={() => onretryregistry()}>再試行</Button>
      </Empty.Content>
    </Empty.Root>
  </main>
{:else if mode === 'choose-main'}
  <main class="grid min-h-dvh place-items-center p-6">
    <Empty.Root class="max-w-md">
      <Empty.Media><Bird strokeWidth={1.75} aria-hidden="true" /></Empty.Media>
      <Empty.Title>メインエージェントが未設定です</Empty.Title>
      <Empty.Description>
        エージェントはいますが、メインエージェントが設定されていません。設定から選んでください。
      </Empty.Description>
      <Empty.Content>
        <Button size="sm" variant="secondary" onclick={onopenmain}>
          設定でメインエージェントを選ぶ
        </Button>
      </Empty.Content>
    </Empty.Root>
  </main>
{:else if mode === 'onboarding'}
  <main class="grid min-h-dvh place-items-center p-6">
    <Empty.Root class="max-w-md">
      <Empty.Media><Bird strokeWidth={1.75} aria-hidden="true" /></Empty.Media>
      <Empty.Title>エージェントはまだいません</Empty.Title>
      {#if seedError}
        <Empty.Description>作成に必要な認証情報を確認できませんでした。</Empty.Description>
      {:else if !missingProviders}
        <Empty.Description>作成に必要な認証情報を確認しています。</Empty.Description>
      {:else if missingProviders[0] === 'any'}
        <Empty.Description>
          プロバイダーを接続すると、最初のエージェントを作成できます。
        </Empty.Description>
      {:else if !ready}
        <Empty.Description>
          {missingProviders.join('、')} の認証情報を登録すると、最初のエージェントを作成できます。
        </Empty.Description>
      {/if}
      <Empty.Content>
        {#if seedError}
          <Button size="sm" variant="secondary" onclick={() => onretryseed()}>再試行</Button>
        {:else if ready}
          <Button size="sm" disabled={creatingFirst} onclick={() => oncreatefirst()}>
            最初のエージェントを作成
          </Button>
        {:else if missingProviders}
          <Button size="sm" variant="secondary" onclick={() => onopencredentials()}>
            認証情報を登録
          </Button>
        {/if}
      </Empty.Content>
    </Empty.Root>
  </main>
{:else if mode === 'agent-not-found'}
  <main class="grid min-h-dvh place-items-center p-6">
    <Empty.Root class="max-w-md">
      <Empty.Media><SearchX strokeWidth={1.75} aria-hidden="true" /></Empty.Media>
      <Empty.Title>エージェントが見つかりません</Empty.Title>
      <Empty.Description>指定されたエージェントは削除されたか、存在しません。</Empty.Description>
      <Empty.Content>
        <Button size="sm" variant="secondary" onclick={() => onopenmain?.()}>
          {mainMissing === true ? '設定でメインエージェントを選ぶ' : 'メインエージェントへ戻る'}
        </Button>
      </Empty.Content>
    </Empty.Root>
  </main>
{:else}
  <div
    data-slot="workspace"
    class="flex h-dvh overflow-hidden bg-background safe-frame"
    aria-busy="true"
  >
    <div data-slot="sidebar" class="hidden h-full w-sidebar shrink-0 bg-sidebar lg:block"></div>
    <main class="flex min-w-0 flex-1 flex-col">
      <header class="flex h-14 shrink-0 items-center border-b px-4 lg:hidden">
        <Skeleton class="h-4 w-24" />
      </header>
      <div class="flex min-h-0 flex-1 flex-col justify-end gap-3 p-4 lg:px-10 lg:pt-12">
        <span class="sr-only" role="status">読み込んでいます</span>
        <div class="mx-auto flex w-full max-w-conversation flex-col gap-3">
          <Skeleton class="ms-auto h-10 w-2/5 rounded-3xl" />
          <Skeleton class="h-16 w-3/5 max-w-message rounded-2xl" />
        </div>
      </div>
      <div class="shrink-0 px-3 pt-1 pb-composer lg:px-10 lg:pt-4">
        <Skeleton class="mx-auto h-12 w-full max-w-composer rounded-3xl" />
      </div>
    </main>
    <div data-slot="profile-panel" class="hidden h-full w-panel shrink-0 border-s xl:block"></div>
  </div>
{/if}
