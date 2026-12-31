<svelte:options namespace="svg" />

<script lang="ts" module>
  const BODY = `
    M -14 3
    C -14 -7, -7.5 -15, 1.4 -15
    C 10.6 -15, 15.9 -8.3, 16 1.6
    C 18.2 8.5, 14.8 15.9, 3.8 16.4
    C -6.5 17.1, -16 13.1, -14 3 Z
  `
  const TAIL = `
    M -11.9 7.9
    C -14.7 7.1, -18.3 6.8, -19.9 7.6
    C -22.2 8.9, -19.9 10.9, -18 10.7
    L -10.3 10.7 Z
    M -11.6 10.5
    C -14.2 10.4, -17.4 10.8, -18.5 12
    C -20 13.7, -17.8 14.5, -16 13.8
    L -9.8 12.2 Z
  `
  const WINGS = {
    folded: `
      M -11.7 0.2
      C -16.2 2.8, -16.9 8.7, -13 11.6
      C -8.4 12.1, -3.8 7.1, -3.6 2.7
      C -5.2 -0.3, -8.7 -0.9, -11.7 0.2 Z
    `,
    raised: `
      M -11.2 4.8
      C -15.7 3.2, -20.8 -2.5, -19 -6.6
      C -16.1 -7, -10.4 -2.3, -8.4 1.1
      Q -6.8 5.9, -11.2 4.8 Z
    `,
    stretched: `
      M -10.8 3.5
      C -15.9 -0.4, -18.2 -8.9, -15.8 -14.4
      C -13.1 -14.1, -9.1 -6.9, -7.8 -0.2
      Q -6.8 4.9, -10.8 3.5 Z
    `,
  }
</script>

<script lang="ts">
  import {
    eyesOf,
    liftsWings,
    type AgentIdentity,
    type AgentPose,
    type AgentProp,
  } from '../model/avatar.js'
  import Accessory from './Accessory.svelte'

  let {
    color,
    plumage,
    accessory,
    pose = 'idle',
    prop,
    tiny = false,
    still = false,
  }: AgentIdentity & {
    pose?: AgentPose
    prop?: AgentProp
    tiny?: boolean
    still?: boolean
  } = $props()

  const bodyClip = $props.id()

  const eyes = $derived(eyesOf(pose))
  const wingsLifted = $derived(liftsWings(pose))
  const wing = $derived.by(() => {
    if (pose === 'stretch') return WINGS.stretched
    return wingsLifted ? WINGS.raised : WINGS.folded
  })
  const belowBowTie = $derived(accessory === 'bowTie' ? 'translate(0 3.4)' : undefined)
</script>

<g
  class={['bird', `pose-${pose}`, `plumage-${plumage}`, tiny && 'tiny', still && 'still']}
  style:--hue={`var(--agent-${color})`}
>
  <g class="breath">
    <g class="torso">
      {@render tail()}
      {@render feet()}
      {#if wingsLifted}
        {@render farWing()}
      {/if}
      {@render body()}
      <Accessory {accessory} {tiny} />
      {@render nearWing()}
      {#if prop === 'pen'}
        {@render paper()}
      {/if}
      {@render face()}
      {#if prop === 'letter'}
        {@render letter()}
      {:else if prop === 'lens'}
        {@render lens()}
      {:else if prop === 'pen'}
        {@render pen()}
      {/if}
    </g>
  </g>
</g>

{#snippet tail()}
  <g class="tail">
    <path class="hue" d={TAIL} />
    <path class="hue-dark" d={TAIL} opacity="0.4" />
  </g>
{/snippet}

{#snippet feet()}
  <path
    class="feet"
    d="
      M -3.8 15.5 v 3
      M -3.8 16.7 l -1.7 1.1
      M -3.8 16.7 l 1.7 1.1
      M 7.2 15.4 v 2.9
      M 7.2 16.5 l -1.7 1.1
      M 7.2 16.5 l 1.7 1.1
    "
  />
{/snippet}

{#snippet body()}
  <path class="body" d={BODY} />
  <clipPath id={bodyClip}><path d={BODY} /></clipPath>
  <g clip-path={`url(#${bodyClip})`}>{@render markings()}</g>
{/snippet}

{#snippet markings()}
  {#if plumage === 'capped'}
    <path
      class="white"
      d="
        M -10.7 -4.6
        C -8.5 -7.5, -4.9 -8.7, -2.1 -8
        C 0.5 -7.4, 2.7 -6.5, 4.8 -6.5
        C 6.9 -6.5, 8 -8.3, 10.3 -8.2
        C 14.2 -8, 18.8 1.7, 18.6 8.3
        C 18.6 16.9, 7.6 20.8, -3.7 17.1
        C -13.2 14.6, -13.6 7.6, -7.2 2.3
        C -12.8 2.3, -12.7 -2, -10.7 -4.6 Z
      "
    />
  {:else if plumage === 'longTailedTit'}
    <path
      class="hue"
      d="
        M -16 -16
        H -3
        C -8 -12, -10.4 -7, -10.4 -1
        C -10.4 4, -9 8, -10 18
        H -20 Z
      "
    />
  {:else if plumage === 'chick'}
    <ellipse class="hue-pale" cx="4.2" cy="14.5" rx="12" ry="8.6" />
  {:else if plumage === 'whitehead'}
    <path
      class="hue"
      d="
        M -20 -3
        C -12 -2, -9 8.2, 3.4 8.8
        C 11.6 9, 15 4.4, 20 -3
        V 20
        H -20 Z
      "
    />
  {:else if plumage === 'barnOwl'}
    <ellipse class="hue-pale" cx="4.2" cy="16" rx="11.5" ry="8.5" />
    <path
      class="white"
      d="
        M 4.2 -7.4
        C 1.6 -11.6, -8.8 -11.4, -8.8 -3.6
        C -8.8 2, 0.4 6.4, 4.2 7.4
        C 8 6.4, 16.4 2, 16.4 -3.6
        C 16.4 -11.4, 6.8 -11.6, 4.2 -7.4 Z
      "
    />
  {/if}
{/snippet}

{#snippet nearWing()}
  <g class="wing">
    <path class="hue" d={wing} />
    <path class="hue-dark" d={wing} opacity="0.3" />
    {#if !wingsLifted}
      <path
        class="feather-lines"
        d="
          M -12.1 5.8 q -0.7 2.1, -2 3.2
          M -8.6 6.2 q -1 2.2, -2.8 3.3
        "
      />
    {/if}
  </g>
{/snippet}

{#snippet farWing()}
  <path
    class="hue-dark"
    d="
      M 12.3 2
      C 15.4 -1.5, 17.8 -5.7, 19.6 -5.5
      C 22.1 -1.5, 18.7 5.6, 14.8 6.3 Z
    "
  />
{/snippet}

{#snippet face()}
  <ellipse class="blush" cx="-3.3" cy="-0.8" rx="1.65" ry="1.1" />
  <ellipse class="blush" cx="11.2" cy="-1.1" rx="1.4" ry="0.95" />
  <g class="eyes">
    <g transform="translate(-2.2 -3.8)">{@render eye('left')}</g>
    <g transform="translate(10.2 -4) scale(0.92)">{@render eye('right')}</g>
  </g>
  <g transform="translate(0 0.65)">
    <path
      class="beak"
      d="
        M 1.4 -2.3
        L 6.5 -3
        L 8.3 -2.1
        Q 7.6 0.5, 5 0.6
        Q 2.7 0.8, 1.4 -2.3 Z
      "
    />
    <path
      class="beak-top"
      d="
        M 1.4 -2.3
        Q 1.9 -4.7, 4.2 -5.2
        Q 6.1 -5.3, 8.3 -2.1
        L 5.2 -1.1 Z
      "
    />
    <path class="beak-line" d="M 1.6 -2.2 L 5.2 -1.1 L 8.1 -2" />
  </g>
{/snippet}

{#snippet eye(side: 'left' | 'right')}
  {#if eyes === 'closed'}
    <path class="eye-line" d="M -1.3 0 q 1.3 1.4, 2.6 0" />
  {:else if eyes === 'happy'}
    <path class="eye-line" d="M -1.3 0.35 q 1.3 -2.2, 2.6 0" />
  {:else if eyes === 'wide'}
    <ellipse class="eye" rx="1.65" ry="2" />
    <circle class="eye-shine" cx="-0.45" cy="-0.7" r="0.46" />
  {:else if eyes === 'cross'}
    <path class="eye-line" d="M -1.2 -1.2 L 1.2 1.2 M 1.2 -1.2 L -1.2 1.2" />
  {:else if eyes === 'worried'}
    <circle class="eye" cy="0.4" r="1.25" />
    <path class="eye-line" d={side === 'left' ? 'M -1.5 -2 l 2.8 -0.9' : 'M 1.5 -2 l -2.8 -0.9'} />
  {:else}
    <ellipse class="eye" rx="1.35" ry="1.65" />
    <circle class="eye-shine" cx="-0.4" cy="-0.6" r="0.36" />
  {/if}
{/snippet}

{#snippet paper()}
  <g transform={belowBowTie}>
    <rect class="paper" x="0.5" y="3.8" width="10" height="8" rx="1.3" />
    <path class="writing" d="M 2.2 6.5 H 8" />
    <path class="writing second-line" d="M 2.2 9 h 4" />
  </g>
{/snippet}

{#snippet pen()}
  <g transform={belowBowTie}>
    <g class="pen">
      <path class="pen-body" d="M 12.4 1.4 L 7.6 7.6" />
      <path class="pen-tip" d="M 7.6 7.6 l -0.9 1.5 l 1.6 -0.6 z" />
    </g>
  </g>
{/snippet}

{#snippet letter()}
  <g transform={belowBowTie}>
    <g transform="translate(1.5 3.5) rotate(-8)">
      <rect class="paper" width="12" height="8.4" rx="1.6" />
      <path class="letter-fold" d="M 1 1.2 l 5 3.4 l 5 -3.4" />
    </g>
  </g>
{/snippet}

{#snippet lens()}
  <g transform="translate(-0.6 0.3)">
    <path class="lens-handle" d="M -4.3 -0.4 l -3.6 4.5" />
    <circle class="lens-glass" cx="-1.6" cy="-4.1" r="4.4" />
  </g>
{/snippet}

<style>
  .bird {
    --hue-dark: oklch(from var(--hue) calc(l * 0.78) c h);
    --hue-soft: color-mix(in oklab, var(--hue) 66%, var(--bird-face));
    --hue-pale: color-mix(in oklab, var(--hue) 26%, var(--bird-face));
    --hue-outline: color-mix(in srgb, var(--hue) 22%, var(--bird-face));
  }
  .hue {
    fill: var(--hue);
  }
  .hue-dark {
    fill: var(--hue-dark);
  }
  .hue-pale {
    fill: var(--hue-pale);
  }
  .white,
  .eye-shine {
    fill: var(--bird-face);
  }

  .body {
    fill: var(--hue);
    stroke: var(--hue-outline);
    stroke-width: 0.4;
    stroke-linejoin: round;
  }
  .plumage-longTailedTit .body,
  .plumage-whitehead .body {
    fill: var(--bird-face);
  }
  .plumage-chick .body {
    fill: var(--hue-soft);
  }

  .eye {
    fill: var(--bird-eye);
  }
  .eye-line {
    fill: none;
    stroke: var(--bird-eye);
    stroke-width: 1.3;
    stroke-linecap: round;
  }
  .blush {
    fill: var(--bird-blush);
    opacity: 0.6;
  }
  .plumage-chick .blush {
    opacity: 0.85;
  }
  .beak {
    fill: var(--bird-beak);
  }
  .beak-top {
    fill: var(--bird-beak-top);
  }
  .beak-line {
    fill: none;
    stroke: var(--bird-bill-line);
    stroke-width: 0.45;
    stroke-linecap: round;
  }
  .feet {
    fill: none;
    stroke: var(--bird-feet);
    stroke-width: 1.35;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .feather-lines {
    fill: none;
    stroke: var(--hue-dark);
    stroke-width: 1.05;
    stroke-linecap: round;
    opacity: 0.6;
  }
  .paper {
    fill: var(--card);
    stroke: var(--input);
    stroke-width: 0.8;
  }
  .letter-fold {
    fill: none;
    stroke: var(--muted-foreground);
    stroke-width: 0.9;
    stroke-linecap: round;
  }
  .writing {
    fill: none;
    stroke: var(--muted-foreground);
    stroke-width: 0.9;
    stroke-linecap: round;
    stroke-dasharray: 6;
    stroke-dashoffset: 0;
  }
  .pen-body {
    fill: none;
    stroke: var(--foreground);
    stroke-width: 1.5;
    stroke-linecap: round;
  }
  .pen-tip {
    fill: var(--foreground);
  }
  .lens-glass {
    fill: var(--bird-face);
    fill-opacity: 0.25;
    stroke: var(--foreground);
    stroke-width: 1.4;
  }
  .lens-handle {
    stroke: var(--foreground);
    stroke-width: 2.2;
    stroke-linecap: round;
  }
  .tiny .feather-lines,
  .tiny .eye-shine,
  .tiny .beak-line,
  .tiny .blush {
    display: none;
  }
  .tiny .feet {
    stroke-width: 1.8;
  }

  .breath,
  .torso {
    transform-origin: 0 16px;
  }
  .wing {
    transform-origin: -4px -1px;
  }
  .tail {
    transform-origin: -13px 8px;
  }
  .eyes {
    transform-origin: 4px -4px;
  }
  .pose-idle:not(.still) .breath,
  .pose-live .breath,
  .pose-worried .breath {
    animation: breathe 3.2s ease-in-out infinite;
  }
  .pose-idle:not(.still) .eyes {
    animation: blink 5.2s infinite;
  }
  .pose-idle:not(.still) .tail {
    animation: sway-tail 3.2s ease-in-out infinite;
  }
  .pose-listen .torso {
    transform: rotate(-7deg);
  }
  .pose-write .torso {
    animation: nod 1.2s ease-in-out infinite;
  }
  .pose-write .pen {
    animation: move-pen 1.2s ease-in-out infinite;
  }
  .pose-write .writing {
    animation: write-line 2.4s linear infinite;
  }
  .pose-write .second-line {
    animation-delay: 1.2s;
  }
  .pose-work .torso {
    animation: search 2.4s ease-in-out infinite;
  }
  .pose-happy .torso {
    animation: cheer 0.62s ease-in-out;
  }
  .pose-happy .wing,
  .pose-live .wing {
    animation: wing-wave 1.4s ease-in-out infinite;
  }
  .pose-surprised .torso {
    animation: jump 0.45s cubic-bezier(0.3, 1.6, 0.5, 1);
  }
  .pose-stretch .torso {
    animation: stretch 1s ease-in-out;
  }
  .pose-tilt .torso {
    transform: rotate(-13deg);
  }
  .pose-worried .torso {
    animation: fidget 2.4s ease-in-out infinite;
  }
  .pose-sleep .breath {
    animation: sleep 3.6s ease-in-out infinite;
  }

  @keyframes breathe {
    0%,
    100% {
      transform: scale(1, 1);
    }
    50% {
      transform: scale(1.015, 1.03);
    }
  }
  @keyframes blink {
    0%,
    88%,
    92%,
    95%,
    100% {
      transform: scaleY(1);
    }
    90%,
    93.5% {
      transform: scaleY(0.08);
    }
  }
  @keyframes sway-tail {
    0%,
    100% {
      transform: rotate(0);
    }
    50% {
      transform: rotate(-6deg);
    }
  }
  @keyframes nod {
    0%,
    100% {
      transform: rotate(0);
    }
    50% {
      transform: rotate(2.5deg);
    }
  }
  @keyframes move-pen {
    0%,
    100% {
      transform: translate(0, 0);
    }
    20% {
      transform: translate(-1.2px, 0.5px);
    }
    40% {
      transform: translate(-2.4px, -0.3px);
    }
    60% {
      transform: translate(-3.4px, 0.5px);
    }
    80% {
      transform: translate(-1.6px, 0.1px);
    }
  }
  @keyframes write-line {
    0% {
      stroke-dashoffset: 6;
    }
    50%,
    100% {
      stroke-dashoffset: 0;
    }
  }
  @keyframes search {
    0%,
    100% {
      transform: rotate(0) translateX(0);
    }
    30% {
      transform: rotate(6deg) translateX(0.6px);
    }
    60% {
      transform: rotate(-3deg) translateX(-0.4px);
    }
  }
  @keyframes cheer {
    0%,
    100% {
      transform: translateY(0) scale(1, 1);
    }
    20% {
      transform: translateY(0) scale(1.02, 0.9);
    }
    40% {
      transform: translateY(-2px) scale(0.96, 1.05);
    }
    62% {
      transform: translateY(0) scale(1.02, 0.94);
    }
    80% {
      transform: translateY(-1.6px) scale(0.98, 1.02);
    }
  }
  @keyframes wing-wave {
    0%,
    100% {
      transform: rotate(0deg);
    }
    50% {
      transform: rotate(7deg);
    }
  }
  @keyframes jump {
    40% {
      transform: translateY(-3px) scale(0.97, 1.04);
    }
  }
  @keyframes stretch {
    30% {
      transform: scale(0.92, 1.1);
    }
    50% {
      transform: scale(0.92, 1.1) rotate(-4deg);
    }
    70% {
      transform: scale(0.92, 1.1) rotate(4deg);
    }
    88% {
      transform: scale(1.01, 0.96);
    }
  }
  @keyframes fidget {
    0%,
    70%,
    100% {
      transform: translateX(0);
    }
    78% {
      transform: translateX(-1.2px);
    }
    86% {
      transform: translateX(1.2px);
    }
  }
  @keyframes sleep {
    0%,
    100% {
      transform: scale(1, 1);
    }
    50% {
      transform: scale(1.03, 0.97);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .bird * {
      animation: none !important;
      transition: none !important;
    }
  }
</style>
