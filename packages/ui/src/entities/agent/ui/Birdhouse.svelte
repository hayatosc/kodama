<svelte:options namespace="svg" />

<script lang="ts" module>
  const PLACEMENTS: Record<AgentAccessory, string | undefined> = {
    none: undefined,
    tuft: 'translate(-.6,1.2)',
    leaf: 'translate(-1,1)',
    flower: 'translate(-1.2,3.6)',
    ribbon: 'translate(-1.4,3.8)',
    bowTie: 'translate(-3.4,5.6)',
    mortarboard: 'translate(-.9,-1.6) scale(.82)',
    beret: 'translate(0,-1.8) scale(.8)',
    strawHat: 'translate(-.8,-1.8) scale(.8)',
    headphones: 'translate(-1.4,2.4) scale(1.02)',
  }
</script>

<script lang="ts">
  import Accessory from './Accessory.svelte'
  import type { AgentAccessory, AgentColor, AgentPlumage } from '../model/avatar.js'
  import type { Snippet } from 'svelte'

  let {
    color,
    plumage = 'capped',
    accessory = 'none',
    tint = false,
    inside,
  }: {
    color: AgentColor
    plumage?: AgentPlumage
    accessory?: AgentAccessory
    tint?: boolean
    inside?: Snippet
  } = $props()

  const growsFromRoof = $derived(accessory === 'tuft' || accessory === 'leaf')
</script>

{#snippet worn()}
  <g transform="translate(55.6,59) scale(2)">
    <g transform={PLACEMENTS[accessory]}>
      <Accessory {accessory} />
    </g>
  </g>
{/snippet}

<g class={['house', tint && ['tint', plumage]]} style:--hue={`var(--agent-${color})`}>
  <ellipse cx="56" cy="119.5" rx="15" ry="2" class="ground" />
  <rect x="52" y="96" width="9" height="24" rx="3" class="post" />
  {#if tint && growsFromRoof}
    {@render worn()}
  {/if}
  <path d="M38 52L26 45v48c0 2 1 3.4 3 4l9 3.6z" class="wood-side" />
  <path
    d="M38 52L58 34 78 52v45.5c0 1.4-1.1 2.5-2.5 2.5h-35c-1.4 0-2.5-1.1-2.5-2.5z"
    class="wood"
  />
  {#if tint && (plumage === 'whitehead' || plumage === 'barnOwl')}
    <path
      d="M38 80Q58 88 78 80V97.5c0 1.4-1.1 2.5-2.5 2.5h-35c-1.4 0-2.5-1.1-2.5-2.5z"
      class="wood-base"
    />
  {/if}
  <g class="flag">
    <path d="M47.5 27.2V13.5" class="pole" />
    <path d="M47.8 13.6l9.6 2.9-9.6 3z" fill="var(--hue)" />
  </g>
  <path d="M57 31.5L35 51 23 44.5 45 25z" class="roof-side" />
  <path d="M34 53.5L58 32 82 53.5" class="roof" />
  {#if tint && plumage === 'barnOwl'}
    <path
      d="M58 73C52 68.6 47.6 64.6 47.6 59.6C47.6 53.4 55.2 52 58 57C60.8 52 68.4 53.4 68.4 59.6C68.4 64.6 64 68.6 58 73Z"
      class="hole"
    />
  {:else}
    <circle cx="58" cy="62" r="8.6" class="hole" />
    <path d="M50.2 62a7.8 7.8 0 0 1 15.6 0" class="hole-rim" />
  {/if}
  {@render inside?.()}
  {#if !tint || accessory !== 'bowTie'}
    <path d="M57 77.5h10.5a2.2 2.2 0 0 1 0 4.4H57z" class="post" />
  {/if}
  {#if tint && !growsFromRoof}
    {@render worn()}
  {/if}
</g>

<style>
  .wood {
    fill: var(--house-wood);
  }
  .wood-side {
    fill: var(--house-wood-side);
  }
  .post {
    fill: var(--house-post);
  }
  .hole {
    fill: var(--house-hole);
  }
  .hole-rim {
    fill: none;
    stroke: #000;
    opacity: 0.15;
    stroke-width: 1.6;
  }
  .roof {
    fill: none;
    stroke: var(--house-roof);
    stroke-width: 7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .roof-side {
    fill: var(--house-roof-side);
  }
  .pole {
    stroke: var(--house-roof);
    stroke-width: 1.4;
    stroke-linecap: round;
  }
  .ground {
    fill: #000;
    opacity: 0.08;
  }
  :global([data-theme='dark']) .ground {
    opacity: 0.4;
  }
  .flag {
    transform-origin: 47.5px 27px;
  }

  .tint .wood {
    fill: var(--hue);
  }
  .tint .wood-side {
    fill: oklch(from var(--hue) calc(l * 0.84) c h);
  }
  .tint .roof {
    stroke: oklch(from var(--hue) calc(l * 0.66) calc(c * 0.9) h);
  }
  .tint .roof-side {
    fill: oklch(from var(--hue) calc(l * 0.74) calc(c * 0.95) h);
  }
  .tint .post {
    fill: oklch(from var(--hue) calc(l * 0.78) c h);
  }
  .tint .hole {
    fill: oklch(from var(--hue) 0.26 calc(c * 0.3) h);
  }
  .longTailedTit .wood,
  .whitehead .wood {
    fill: var(--bird-face);
  }
  .longTailedTit .wood-side,
  .whitehead .wood-side {
    fill: color-mix(in oklab, var(--hue) 42%, var(--bird-face));
  }
  .chick .wood {
    fill: color-mix(in oklab, var(--hue) 66%, var(--bird-face));
  }
  .chick .wood-side {
    fill: var(--hue);
  }
  .longTailedTit .roof,
  .chick .roof,
  .whitehead .roof {
    stroke: var(--hue);
  }
  .whitehead .wood-base {
    fill: var(--hue);
  }
  .barnOwl .wood-base {
    fill: color-mix(in oklab, var(--hue) 26%, var(--bird-face));
  }
  .tint .flag,
  .tint .ground {
    display: none;
  }
</style>
