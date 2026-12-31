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
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Card from '#shared/ui/card/index.js'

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
  <Card.Root>
    <Card.Header>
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
          <h1 class="type-lg font-semibold">{copy.title}</h1>
        </div>
        <Badge variant={unfinished ? 'destructive' : copy.tone}>
          {unfinished
            ? '一部未完了'
            : parsed.outcome === 'completed'
              ? '完了'
              : copy.tone === 'destructive'
                ? 'エラー'
                : '中断'}
        </Badge>
      </div>
      <Card.Description>{copy.description}</Card.Description>
    </Card.Header>
    <Card.Content class="flex flex-col gap-4">
      {#if parsed.discovery}
        <Callout.Root variant={parsed.discovery === 'failed' ? 'destructive' : 'live'}>
          <Callout.Title>会話から頼んだツール</Callout.Title>
          <Callout.Description>{MCP_DISCOVERY_OUTCOME_WORDS[parsed.discovery]}</Callout.Description>
        </Callout.Root>
      {/if}
      {#if parsed.sync}
        <Callout.Root
          variant={
            parsed.sync === 'failed'
              ? 'destructive'
              : parsed.sync === 'synced'
                ? 'live'
                : parsed.sync === 'pending' || parsed.sync === 'partial'
                  ? 'running'
                  : 'neutral'
          }
        >
          <Callout.Title>エージェントへの反映</Callout.Title>
          <Callout.Description>{MCP_SYNC_OUTCOME_WORDS[parsed.sync]}</Callout.Description>
        </Callout.Root>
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
    </Card.Content>
  </Card.Root>
</main>
