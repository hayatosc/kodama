<script lang="ts">
  import { resolve } from '$app/paths'
  import { ArrowLeft } from '@lucide/svelte'
  import { buttonVariants } from '#shared/ui/button/index.js'
  import * as Tabs from '#shared/ui/tabs/index.js'
  import { Toaster } from '#shared/ui/toast/index.js'
  import AgentsPanel from './AgentsPanel.svelte'
  import AuditPanel from './AuditPanel.svelte'
  import ConsistencyPanel from './ConsistencyPanel.svelte'
  import CredentialsPanel from './CredentialsPanel.svelte'
  import UsagePanel from './UsagePanel.svelte'

  let tab = $state('agents')
</script>

<main class="mx-auto flex min-h-dvh max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6">
  <header class="flex items-center gap-3">
    <a
      href={resolve('/')}
      class={buttonVariants({ variant: 'ghost', size: 'icon' })}
      aria-label="ワークスペースへ戻る"
    >
      <ArrowLeft aria-hidden="true" strokeWidth={1.75} />
    </a>
    <h1 class="type-2xl font-semibold">管理</h1>
  </header>

  <Tabs.Root bind:value={tab}>
    <Tabs.List aria-label="管理の項目">
      <Tabs.Trigger value="agents">エージェント</Tabs.Trigger>
      <Tabs.Trigger value="credentials">認証情報</Tabs.Trigger>
      <Tabs.Trigger value="usage">使用量</Tabs.Trigger>
      <Tabs.Trigger value="audit">監査</Tabs.Trigger>
      <Tabs.Trigger value="consistency">整合性</Tabs.Trigger>
    </Tabs.List>
    <Tabs.Content value="agents"><AgentsPanel /></Tabs.Content>
    <Tabs.Content value="credentials"><CredentialsPanel /></Tabs.Content>
    <Tabs.Content value="usage"><UsagePanel /></Tabs.Content>
    <Tabs.Content value="audit"><AuditPanel /></Tabs.Content>
    <Tabs.Content value="consistency"><ConsistencyPanel /></Tabs.Content>
  </Tabs.Root>
</main>
<Toaster />
