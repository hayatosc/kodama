<svelte:options namespace="svg" />

<script lang="ts" module>
  const PETAL_ANGLES = [0, 72, 144, 216, 288]
</script>

<script lang="ts">
  import type { AgentAccessory } from '../model/avatar.js'

  let {
    accessory,
    tiny = false,
  }: {
    accessory: AgentAccessory
    tiny?: boolean
  } = $props()
</script>

{#if accessory === 'tuft'}
  <path
    class="line hue"
    d="
      M 1.8 -14.2
      C 0.8 -16.4, 1.8 -18, 3.6 -18.7
      M 2.6 -14.2
      C 3.4 -15.8, 5 -16.6, 6.8 -16.6
    "
    stroke-width={tiny ? 2.2 : 1.8}
  />
{:else if accessory === 'leaf'}
  <path class="line vein" d="M 2.4 -14.2 C 2.4 -15.6, 2.8 -16.4, 3.6 -17" stroke-width="1.3" />
  <path
    class="leaf"
    d="
      M 3.2 -16.4
      C 4.2 -20.4, 8.4 -21, 12 -19.2
      C 10.6 -15.6, 6.8 -14, 3.2 -16.4 Z
    "
  />
  <path class="line vein" d="M 3.8 -16.6 C 6 -17.4, 8 -18.2, 10 -18.8" stroke-width="0.6" />
{:else if accessory === 'flower'}
  <g transform="translate(-5.4 -11.4) rotate(-12)">
    {#each PETAL_ANGLES as angle (angle)}
      <circle class="petal" cy="-2.5" r="1.95" transform={`rotate(${angle})`} />
    {/each}
    <circle class="gold" r="1.55" />
  </g>
{:else if accessory === 'ribbon'}
  <g class="outlined" transform="translate(-4.4 -11.8) rotate(-26)">
    <path
      class="red"
      d="
        M 0 0
        C -1.4 -2.4, -4 -4, -5.4 -3.2
        C -6.8 -2.2, -6.8 2.2, -5.4 3.2
        C -4 4, -1.4 2.4, 0 0 Z
        M 0 0
        C 1.4 -2.4, 4 -4, 5.4 -3.2
        C 6.8 -2.2, 6.8 2.2, 5.4 3.2
        C 4 4, 1.4 2.4, 0 0 Z
      "
    />
    <circle class="red-dark" r="1.6" />
  </g>
{:else if accessory === 'bowTie'}
  <g class="outlined" transform="translate(4.6 4.4)">
    <path
      class="navy"
      d="
        M 0 0
        C -1.4 -2, -4.6 -2.8, -4.8 -1.2
        V 1.2
        C -4.6 2.8, -1.4 2, 0 0 Z
        M 0 0
        C 1.4 -2, 4.6 -2.8, 4.8 -1.2
        V 1.2
        C 4.6 2.8, 1.4 2, 0 0 Z
      "
    />
    <circle class="navy-light" r="1.2" />
  </g>
{:else if accessory === 'mortarboard'}
  <g transform="rotate(5 3 -14)">
    <path
      class="navy-dark"
      d="
        M -5.6 -14.6
        C -5.6 -11, -5.4 -10.4, -5.4 -9.6
        C -1 -11.6, 7 -11.6, 11.4 -9.6
        C 11.4 -10.4, 11.6 -11, 11.6 -14.6 Z
      "
    />
    <path
      class="navy"
      d="
        M 3 -19.6
        L 14.8 -15.7
        Q 15.8 -15.3, 14.8 -14.9
        L 3.6 -11.4
        Q 3 -11.2, 2.4 -11.4
        L -8.8 -14.9
        Q -9.8 -15.3, -8.8 -15.7 Z
      "
    />
    <path class="line cord" d="M 3 -15.4 C 7 -15.4, 11.4 -15, 13.4 -14 V -11" stroke-width="0.9" />
    <path class="gold" d="M 12.6 -11.4 h 1.7 l 0.4 2.7 h -2.5 z" />
    <circle class="gold" cx="3" cy="-15.4" r="0.9" />
  </g>
{:else if accessory === 'beret'}
  <g transform="rotate(-8 2 -12)">
    <path class="line band" d="M 1.4 -18.4 L 2 -20" stroke-width="1.3" />
    <path
      class="red"
      d="
        M -8.4 -11.6
        C -11.6 -14.4, -6 -18.8, 1.6 -18.8
        C 9.6 -18.8, 14 -15, 11.4 -11.8
        C 10 -10.4, 6 -12.2, 1.6 -12.2
        C -3 -12.2, -6.8 -10.2, -8.4 -11.6 Z
      "
    />
    <path class="line band" d="M -7.4 -11.4 C -4 -13, 6.4 -13.2, 10.4 -11.6" stroke-width="1.3" />
  </g>
{:else if accessory === 'strawHat'}
  <g transform="rotate(-4 2 -12)">
    <path
      class="straw"
      d="
        M -5.4 -12.4
        C -5.4 -17.4, -2.4 -19, 2.6 -19
        C 7.6 -19, 10.6 -17.4, 10.6 -12.4 Z
      "
    />
    <path
      class="red"
      d="
        M -5.5 -14.6
        C -1 -13.4, 6.4 -13.4, 10.7 -14.6
        V -12
        H -5.5 Z
      "
    />
    <ellipse class="straw-dark" cx="2.6" cy="-11.8" rx="12.4" ry="2.3" />
    <path class="line brim" d="M -9.8 -11.8 C -4 -10.6, 9 -10.6, 15 -11.8" stroke-width="0.7" />
  </g>
{:else if accessory === 'headphones'}
  <path
    class="line headband"
    d="
      M -10.6 -4
      C -11 -11.4, -5.6 -17.2, 2 -17.2
      C 9.6 -17.2, 15.8 -11.4, 15.6 -4.4
    "
    stroke-width="1.7"
  />
  <rect class="navy" x="-13" y="-6.6" width="4.4" height="7" rx="2.1" />
  <rect class="cushion" x="-10" y="-6" width="2.2" height="5.8" rx="1.1" />
  <rect class="navy" x="14" y="-6.6" width="3.4" height="6.6" rx="1.7" />
{/if}

<style>
  .line {
    fill: none;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .outlined {
    stroke: var(--bird-face);
    stroke-width: 0.6;
  }
  .hue {
    stroke: var(--hue);
  }
  .leaf {
    fill: var(--accessory-leaf);
  }
  .vein {
    stroke: var(--accessory-leaf-dark);
  }
  .petal {
    fill: var(--accessory-petal);
    stroke: var(--accessory-petal-edge);
    stroke-width: 0.5;
  }
  .gold {
    fill: var(--accessory-gold);
  }
  .cord {
    stroke: var(--accessory-gold);
  }
  .red {
    fill: var(--accessory-red);
  }
  .red-dark {
    fill: var(--accessory-red-dark);
  }
  .band {
    stroke: var(--accessory-red-dark);
  }
  .navy {
    fill: var(--accessory-navy);
  }
  .navy-dark {
    fill: var(--accessory-navy-dark);
  }
  .navy-light {
    fill: var(--accessory-navy-light);
  }
  .headband {
    stroke: var(--accessory-navy);
  }
  .cushion {
    fill: var(--accessory-cushion);
  }
  .straw {
    fill: var(--accessory-straw);
  }
  .straw-dark {
    fill: var(--accessory-straw-dark);
  }
  .brim {
    stroke: var(--accessory-straw-light);
  }
</style>
