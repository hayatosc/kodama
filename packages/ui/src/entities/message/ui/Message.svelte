<script lang="ts">
  import { resolve } from '$app/paths'
  import { AgentAvatar } from '#entities/agent/@x/message.js'
  import { encodeAgentId } from '#shared/lib/agent-id-url.js'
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
        entryKey?: string
        sending?: boolean
      }
    | {
        role: 'thinking'
        typing?: boolean
      }
    | {
        role: 'assistant'
        entryKey?: string
        streaming?: boolean
      }
    | {
        role: 'peer'
        entryKey?: string
        from: PeerSender
        /** The agent whose direct chat the name opens. */
        chatWith?: string
        streaming?: boolean
      }
  )

  const props: Props = $props()

  const shortRow =
    'scroll-anchored:[contain-intrinsic-block-size:auto_2.75rem] scroll-anchored:[content-visibility:auto] scroll-anchored:[overflow-clip-margin:0.75rem]'
  const longRow =
    'scroll-anchored:[contain-intrinsic-block-size:auto_20rem] scroll-anchored:[content-visibility:auto] scroll-anchored:[overflow-clip-margin:0.75rem]'
</script>

{#snippet avatar(from: PeerSender)}
  <AgentAvatar
    color={from.color}
    plumage={from.plumage}
    accessory={from.accessory}
    pose={from.pose}
    size={32}
    badge={false}
  />
{/snippet}

{#if props.role === 'user'}
  <div
    data-slot="message"
    data-role={props.sending ? 'outgoing' : 'user'}
    data-entry-key={props.entryKey}
    data-delivery={props.sending ? 'sending' : undefined}
    aria-busy={props.sending ? true : undefined}
    class={cn(
      'ms-auto w-fit max-w-17/20 px-3.5 py-2 lg:max-w-3/4',
      'rounded-3xl bg-primary text-primary-foreground',
      'leading-7 font-semibold wrap-anywhere whitespace-pre-wrap',
      props.sending ? 'opacity-80' : shortRow,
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
    <span class="min-w-0 wrap-anywhere">{@render props.children()}</span>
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
{:else}
  <div
    data-slot="message"
    data-role={props.role}
    data-entry-key={props.entryKey}
    class={cn(
      'flex w-fit max-w-full min-w-0 items-start gap-2',
      !props.streaming && longRow,
      props.class,
    )}
  >
    {#if props.role === 'peer'}
      {#if props.chatWith}
        <a
          href={resolve('/(workspace)/agents/[id]', { id: encodeAgentId(props.chatWith) })}
          class="shrink-0 rounded-full"
          tabindex="-1"
          aria-hidden="true"
        >
          {@render avatar(props.from)}
        </a>
      {:else}
        {@render avatar(props.from)}
      {/if}
    {/if}
    <div class="max-w-message min-w-0">
      {#if props.role === 'peer'}
        <p class="mb-1 truncate ps-1 text-sm font-semibold">
          {#if props.chatWith}
            <a
              href={resolve('/(workspace)/agents/[id]', { id: encodeAgentId(props.chatWith) })}
              class="hover:underline"
              aria-label={`${props.from.name} と直接話す`}
              title={`${props.from.name} と直接話す`}
            >
              {props.from.name}
            </a>
          {:else}
            {props.from.name}
          {/if}
        </p>
      {/if}
      <Prose
        streaming={props.streaming}
        class={cn(
          'w-fit max-w-full rounded-2xl bg-muted px-3.5 py-2.5',
          props.role === 'peer' && 'rounded-ss-sm',
        )}
      >
        {@render props.children()}
      </Prose>
    </div>
  </div>
{/if}
