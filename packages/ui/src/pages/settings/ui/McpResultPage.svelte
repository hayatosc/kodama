<script lang="ts">
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import CircleAlert from '@lucide/svelte/icons/circle-alert'
  import CircleCheck from '@lucide/svelte/icons/circle-check'
  import ShieldCheck from '@lucide/svelte/icons/shield-check'
  import { settingsHash } from '#shared/config/settings-route.js'
  import { watch } from '#shared/lib/effects/index.js'
  import {
    MCP_CALLBACK_OUTCOME_WORDS,
    MCP_DISCOVERY_OUTCOME_WORDS,
    MCP_OAUTH_BROADCAST_CHANNEL,
    MCP_SYNC_OUTCOME_WORDS,
    parseMcpCallbackResult,
    type McpOAuthBroadcast,
  } from '#shared/lib/mcp.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { buttonVariants } from '#shared/ui/button/index.js'
  import * as Section from '#shared/ui/section/index.js'

  const parsed = $derived(parseMcpCallbackResult(page.url.searchParams))
  const copy = $derived(MCP_CALLBACK_OUTCOME_WORDS[parsed.outcome])
  const unfinished = $derived(
    parsed.outcome === 'completed' &&
      (parsed.discovery === 'failed' || parsed.sync === 'failed' || parsed.sync === 'partial'),
  )

  watch(
    () => parsed,
    (current) => {
      // Require a verified callback transaction ID so arbitrary visits to /auth/mcp/result never
      // trigger broadcasts or advance an unrelated open connect dialog.
      if (!current.transactionId) return
      const payload: McpOAuthBroadcast = {
        type: 'kodama:mcp-oauth-result',
        transactionId: current.transactionId,
        outcome: current.outcome,
        ...(current.discovery ? { discovery: current.discovery } : {}),
        ...(current.sync ? { sync: current.sync } : {}),
      }
      const channel = new BroadcastChannel(MCP_OAUTH_BROADCAST_CHANNEL)
      channel.postMessage(payload)
      if (
        current.outcome === 'completed' &&
        (window.opener !== null || window.name === 'kodama_mcp_oauth')
      ) {
        window.close()
      }
      return () => channel.close()
    },
  )
</script>

<main class="mx-auto flex min-h-dvh w-full max-w-xl flex-col justify-center gap-6 px-4 py-8">
  <Section.Root>
    <Section.Header>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          {#if parsed.outcome === 'completed'}
            <CircleCheck class="size-5 text-live" aria-hidden="true" strokeWidth={1.75} />
          {:else if copy.tone === 'destructive'}
            <CircleAlert class="size-5 text-destructive" aria-hidden="true" strokeWidth={1.75} />
          {:else}
            <ShieldCheck
              class="size-5 text-muted-foreground"
              aria-hidden="true"
              strokeWidth={1.75}
            />
          {/if}
          <h1 class="type-2xl font-semibold">{copy.title}</h1>
        </div>
        {#if unfinished}<Badge variant="destructive">一部未完了</Badge>{/if}
      </div>
      <Section.Description>{copy.description}</Section.Description>
    </Section.Header>
    <Section.Content class="flex flex-col gap-4">
      {#if parsed.discovery}
        <div>
          <h2 class="text-sm font-semibold">会話から頼んだツール</h2>
          <p class={parsed.discovery === 'failed' ? 'text-destructive' : 'text-muted-foreground'}>
            {MCP_DISCOVERY_OUTCOME_WORDS[parsed.discovery]}
          </p>
        </div>
      {/if}
      {#if parsed.sync}
        <div>
          <h2 class="text-sm font-semibold">エージェントへの反映</h2>
          <p class={parsed.sync === 'failed' ? 'text-destructive' : 'text-muted-foreground'}>
            {MCP_SYNC_OUTCOME_WORDS[parsed.sync]}
          </p>
        </div>
      {/if}
      <div class="flex flex-wrap gap-2">
        <a
          href={resolve(settingsHash({ section: 'mcp' }))}
          class={buttonVariants({ variant: 'primary' })}
        >
          MCP 設定を開く
        </a>
        <a href={resolve('/(workspace)')} class={buttonVariants({ variant: 'secondary' })}>
          ワークスペースへ戻る
        </a>
      </div>
    </Section.Content>
  </Section.Root>
</main>
