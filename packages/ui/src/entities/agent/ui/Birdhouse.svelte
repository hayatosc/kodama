<svelte:options namespace="svg" />

<script lang="ts" module>
  const ACCESSORY_PLACEMENTS: Record<AgentAccessory, string | undefined> = {
    none: undefined,
    tuft: 'translate(-0.6 1.2)',
    leaf: 'translate(-1 1)',
    flower: 'translate(-1.2 3.6)',
    ribbon: 'translate(-1.4 3.8)',
    bowTie: 'translate(-3.4 5.6)',
    mortarboard: 'translate(-0.9 -1.6) scale(0.82)',
    beret: 'translate(0 -1.8) scale(0.8)',
    strawHat: 'translate(-0.8 -1.8) scale(0.8)',
    headphones: 'translate(-1.4 2.4) scale(1.02)',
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
    inside?: Snippet
  } & (
    | { tint: true; plumage: AgentPlumage; accessory: AgentAccessory }
    | { tint?: false; plumage?: undefined; accessory?: undefined }
  ) = $props()

  const sproutsFromRoof = $derived(accessory === 'tuft' || accessory === 'leaf')
</script>

<g class={[tint && 'tint', `plumage-${plumage}`]} style:--hue={`var(--agent-${color})`}>
  <ellipse cx="56" cy="119.5" rx="15" ry="2" class="ground" />
  <rect x="52" y="96" width="9" height="24" rx="3" class="post" />
  {#if sproutsFromRoof}
    {@render placedAccessory()}
  {/if}
  <path
    class="wood-side"
    d="
      M 38 52
      L 26 45
      v 48
      c 0 2, 1 3.4, 3 4
      l 9 3.6 z
    "
  />
  <path
    class="wood"
    d="
      M 38 52
      L 58 34
      L 78 52
      v 45.5
      c 0 1.4, -1.1 2.5, -2.5 2.5
      h -35
      c -1.4 0, -2.5 -1.1, -2.5 -2.5 z
    "
  />
  {#if plumage === 'whitehead' || plumage === 'barnOwl'}
    <path
      class="wood-base"
      d="
        M 38 80
        Q 58 88, 78 80
        V 97.5
        c 0 1.4, -1.1 2.5, -2.5 2.5
        h -35
        c -1.4 0, -2.5 -1.1, -2.5 -2.5 z
      "
    />
  {/if}
  <g class="flag">
    <path class="pole" d="M 47.5 27.2 V 13.5" />
    <path d="M 47.8 13.6 l 9.6 2.9 l -9.6 3 z" fill="var(--hue)" />
  </g>
  <path class="roof-side" d="M 57 31.5 L 35 51 L 23 44.5 L 45 25 z" />
  <path class="roof" d="M 34 53.5 L 58 32 L 82 53.5" />
  {#if plumage === 'barnOwl'}
    <path
      class="hole"
      d="
        M 58 73
        C 52 68.6, 47.6 64.6, 47.6 59.6
        C 47.6 53.4, 55.2 52, 58 57
        C 60.8 52, 68.4 53.4, 68.4 59.6
        C 68.4 64.6, 64 68.6, 58 73 Z
      "
    />
  {:else}
    <circle cx="58" cy="62" r="8.6" class="hole" />
    <path class="hole-rim" d="M 50.2 62 a 7.8 7.8 0 0 1 15.6 0" />
  {/if}
  {@render inside?.()}
  {#if accessory !== 'bowTie'}
    <path class="post" d="M 57 77.5 h 10.5 a 2.2 2.2 0 0 1 0 4.4 H 57 z" />
  {/if}
  {#if !sproutsFromRoof}
    {@render placedAccessory()}
  {/if}
</g>

{#snippet placedAccessory()}
  <g transform="translate(55.6 59) scale(2)">
    <g transform={ACCESSORY_PLACEMENTS[accessory]}>
      <Accessory {accessory} />
    </g>
  </g>
{/snippet}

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
  .plumage-longTailedTit .wood,
  .plumage-whitehead .wood {
    fill: var(--bird-face);
  }
  .plumage-longTailedTit .wood-side,
  .plumage-whitehead .wood-side {
    fill: color-mix(in oklab, var(--hue) 42%, var(--bird-face));
  }
  .plumage-chick .wood {
    fill: color-mix(in oklab, var(--hue) 66%, var(--bird-face));
  }
  .plumage-chick .wood-side {
    fill: var(--hue);
  }
  .plumage-longTailedTit .roof,
  .plumage-chick .roof,
  .plumage-whitehead .roof {
    stroke: var(--hue);
  }
  .plumage-whitehead .wood-base {
    fill: var(--hue);
  }
  .plumage-barnOwl .wood-base {
    fill: color-mix(in oklab, var(--hue) 26%, var(--bird-face));
  }
  .tint .flag,
  .tint .ground {
    display: none;
  }
</style>
