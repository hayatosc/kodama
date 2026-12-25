<script lang="ts">
  import { AgentAvatar } from '#entities/agent/@x/message.js'
  import { cn } from '#shared/lib/utils.js'
  import Prose from './Prose.svelte'
  import type { PeerSender } from '../model/message.js'
  import type { Snippet } from 'svelte'

  type Props = {
    children: Snippet
    class?: string
  } & (
    | {
        role: 'user'
        delivery?: 'sending' | 'failed'
      }
    | {
        role: 'thinking'
        typing?: boolean
      }
    | {
        role: 'assistant'
        streaming?: boolean
      }
    | {
        role: 'peer'
        from: PeerSender
        streaming?: boolean
      }
  )

  const props: Props = $props()

  const shortRow =
    'scroll-anchored:[contain-intrinsic-block-size:auto_2.75rem] scroll-anchored:[content-visibility:auto]'
  const longRow =
    'scroll-anchored:[contain-intrinsic-block-size:auto_20rem] scroll-anchored:[content-visibility:auto]'
</script>

{#if props.role === 'user'}
  <div
    data-slot="message"
    data-role={props.delivery ? 'outgoing' : 'user'}
    data-delivery={props.delivery}
    aria-busy={props.delivery === 'sending' ? true : undefined}
    class={cn(
      'ms-auto w-fit max-w-17/20 px-3.5 py-2 lg:max-w-3/4',
      'rounded-3xl bg-primary text-primary-foreground',
      'leading-7 font-semibold wrap-anywhere whitespace-pre-wrap',
      props.delivery ? props.delivery === 'sending' && 'opacity-80' : shortRow,
      props.class,
    )}
  >
    <span class="sr-only">あなた:</span>{@render props.children()}
  </div>
{:else if props.role === 'thinking'}
  <div
    data-slot="message"
    data-role="thinking"
    class={cn(
      'inline-flex w-fit max-w-full items-center gap-2 px-3.5 py-1.5',
      'rounded-2xl bg-muted leading-7',
      !props.typing && shortRow,
      props.class,
    )}
  >
    <span>{@render props.children()}</span>
    {#if props.typing}
      <span class="inline-flex gap-1" aria-hidden="true">
        {#each ['', 'delay-200', 'delay-400'] as delay (delay)}
          <i
            class={cn(
              'size-1.5 rounded-full bg-muted-foreground motion-safe:animate-typing forced-colors:bg-canvas-text',
              delay,
            )}
          ></i>
        {/each}
      </span>
    {/if}
  </div>
{:else if props.role === 'assistant'}
  <div
    data-slot="message"
    data-role="assistant"
    class={cn(
      'w-fit max-w-message rounded-2xl bg-muted px-3.5 py-2.5',
      !props.streaming && longRow,
      props.class,
    )}
  >
    <Prose streaming={props.streaming}>{@render props.children()}</Prose>
  </div>
{:else}
  <div
    data-slot="message"
    data-role="peer"
    class={cn(
      'w-fit max-w-message rounded-2xl border bg-background px-3.5 py-2.5',
      !props.streaming && longRow,
      props.class,
    )}
  >
    <p class="mb-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <AgentAvatar
        color={props.from.color}
        plumage={props.from.plumage}
        accessory={props.from.accessory}
        pose={props.from.pose}
        size={20}
        badge={false}
      /><span class="font-semibold text-foreground">
        {props.from.name}
      </span>
    </p>
    <Prose streaming={props.streaming}>{@render props.children()}</Prose>
  </div>
{/if}
