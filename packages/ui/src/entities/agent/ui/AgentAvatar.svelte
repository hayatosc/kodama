<script lang="ts" module>
  const HOUSE_DROP_BY_ACCESSORY: Partial<Record<AgentAccessory, number>> = {
    tuft: 3.4,
    leaf: 4,
    mortarboard: 4.6,
    beret: 4.6,
    strawHat: 4.6,
    headphones: 3.2,
  }
</script>

<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import {
    badgeOf,
    defaultProp,
    isHome,
    scaleOf,
    wearsHat,
    type AgentAccessory,
    type AgentIdentity,
    type AgentMark,
    type AgentPose,
    type AgentProp,
  } from '../model/avatar.js'
  import Bird from './Bird.svelte'
  import Birdhouse from './Birdhouse.svelte'

  let {
    color,
    plumage,
    accessory,
    pose = 'idle',
    prop,
    mark,
    size = 36,
    badge = true,
    label,
    class: className,
  }: AgentIdentity & {
    pose?: AgentPose
    prop?: AgentProp | null
    mark?: AgentMark
    size?: 20 | 32 | 36 | 40 | 56 | 72
    badge?: boolean
    label?: string
    class?: string
  } = $props()

  const discClip = $props.id()

  const tiny = $derived(size <= 20)
  // Each moving bird is laid out again on every frame, so a list of resting ones slows typing.
  const still = $derived(size < 56)
  const stance = $derived(
    wearsHat(accessory)
      ? `translate(2 1.6) scale(${scaleOf(pose) * 0.95})`
      : `translate(2.2 0.2) scale(${scaleOf(pose)})`,
  )
  const held = $derived.by(() => {
    if (tiny || prop === null) return undefined
    return prop ?? defaultProp(pose)
  })
  const badgeKind = $derived(badge && !tiny && held === undefined ? badgeOf(pose) : undefined)
</script>

<span
  class={cn('avatar relative inline-block shrink-0', className)}
  style:--size={`${size}px`}
  style:--hue={`var(--agent-${color})`}
  role={label === undefined ? undefined : 'img'}
  aria-label={label}
  aria-hidden={label === undefined ? 'true' : undefined}
  data-pose={pose}
>
  <svg viewBox="-20 -20 40 40" class={['disc', pose === 'paused' && 'gray']}>
    <defs>
      <clipPath id={discClip}><circle r="20" /></clipPath>
    </defs>
    <circle r="20" class="backdrop" />
    <g clip-path={`url(#${discClip})`}>
      {#if isHome(pose)}
        <g transform={`translate(0 ${HOUSE_DROP_BY_ACCESSORY[accessory] ?? 0})`}>
          <g transform="translate(-27.8 -29.5) scale(0.5)">
            <Birdhouse {color} {plumage} {accessory} tint />
          </g>
          {#if pose === 'sleep' && !tiny}
            <g class="snore">
              <text x="4.2" y="0.6">z</text>
              <text x="7.6" y="-4.2">z</text>
              <text x="10.6" y="-8.6">z</text>
            </g>
          {/if}
        </g>
      {:else}
        <g transform={stance}>
          <Bird {color} {plumage} {accessory} {pose} prop={held} {tiny} {still} />
        </g>
      {/if}
    </g>
    {#if mark && !tiny}
      <text class="mark" x="11" y="-10">{mark}</text>
    {/if}
  </svg>
  {#if badgeKind}
    <span class={['badge', badgeKind]}></span>
  {/if}
</span>

<style>
  .avatar {
    width: var(--size);
    height: var(--size);
  }
  .disc {
    --background: #ffffff;
    --foreground: #0a0a0a;
    --card: #ffffff;
    --input: #767676;
    --muted-foreground: #636363;
    --house-hole: #2b2b2b;
    display: block;
    width: 100%;
    height: 100%;
    overflow: hidden;
  }
  .backdrop {
    fill: color-mix(in oklab, var(--hue) 18%, var(--background));
  }
  .gray {
    filter: grayscale(1);
  }
  .mark {
    font: 600 11px var(--font-sans);
    fill: var(--foreground);
  }
  .badge {
    position: absolute;
    right: -2px;
    bottom: -2px;
    width: 30%;
    height: 30%;
    min-width: 10px;
    min-height: 10px;
    border-radius: 9999px;
    box-shadow: 0 0 0 2px var(--badge-ring, var(--background));
  }
  .badge.live {
    background: var(--live);
  }
  .badge.error {
    background: var(--destructive);
  }

  .snore text {
    font: 600 7px var(--font-sans);
    fill: var(--bird-face);
    paint-order: stroke;
    stroke: oklch(from var(--hue) calc(l * 0.55) c h);
    stroke-width: 1.2px;
    stroke-linejoin: round;
    opacity: 0;
    transform-box: fill-box;
    transform-origin: center;
    animation: drift-up 3s ease-out infinite;
  }
  .snore text:nth-child(2) {
    font-size: 6px;
    animation-delay: 1s;
  }
  .snore text:nth-child(3) {
    font-size: 5px;
    animation-delay: 2s;
  }
  @keyframes drift-up {
    0% {
      opacity: 0;
      transform: translate(-3px, 4px) scale(0.6);
    }
    20%,
    75% {
      opacity: 1;
    }
    100% {
      opacity: 0;
      transform: translate(1px, -1.5px) scale(1);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .snore text {
      animation: none;
      opacity: 1;
    }
  }
</style>
