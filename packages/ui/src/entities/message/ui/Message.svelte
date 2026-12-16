<script lang="ts">
  import { AgentAvatar } from '#entities/agent/@x/message.js'
  import { cn } from '#shared/lib/utils.js'
  import Prose from './Prose.svelte'
  import type { PeerSender } from '../model/message.js'
  import type { Snippet } from 'svelte'

  type Props = {
    /** The utterance: plain text for user and thinking, rendered Markdown otherwise. */
    children: Snippet
    class?: string
  } & (
    | {
        role: 'user'
        /**
         * Set while the transcript entry does not exist yet. The pill keeps the user's shape but
         * is not a committed message: a failed admission must not count as one.
         */
        delivery?: 'sending' | 'failed'
      }
    | {
        role: 'thinking'
        /** Only the latest thinking pill shows the typing dots. */
        typing?: boolean
      }
    | {
        role: 'assistant'
        /** While the reply is still arriving, a caret follows its last block. */
        streaming?: boolean
      }
    | {
        role: 'peer'
        from: PeerSender
        streaming?: boolean
      }
  )

  const props: Props = $props()
</script>

<!--
  One utterance. The four kinds differ by shape: the user's pill on
  the right, a thinking pill, the agent's bubble, and a bordered message from another agent with
  its sender above. The conversation is with one agent, so its bubbles carry no name; only peer
  messages do. Screen readers hear the user's pill introduced as theirs, since its shape alone
  does not say whose it is. On a phone the pill may take 85% of the width rather than 75%.
-->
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
      props.delivery === 'sending' && 'opacity-80',
      props.class,
    )}
  >
    <span class="sr-only">あなた: </span>{@render props.children()}
  </div>
{:else if props.role === 'thinking'}
  <div
    data-slot="message"
    data-role="thinking"
    class={cn(
      'inline-flex w-fit max-w-full items-center gap-2 px-3.5 py-1.5',
      'rounded-2xl bg-muted leading-7',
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
    class={cn('w-fit max-w-message rounded-2xl bg-muted px-3.5 py-2.5', props.class)}
  >
    <Prose streaming={props.streaming}>{@render props.children()}</Prose>
  </div>
{:else}
  <div
    data-slot="message"
    data-role="peer"
    class={cn('w-fit max-w-message rounded-2xl border bg-background px-3.5 py-2.5', props.class)}
  >
    <p class="mb-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <AgentAvatar color={props.from.color} pose={props.from.pose} size={20} badge={false} /><span
        class="font-semibold text-foreground">{props.from.name}</span
      ><span>· hop {props.from.hop}</span>
    </p>
    <Prose streaming={props.streaming}>{@render props.children()}</Prose>
  </div>
{/if}
