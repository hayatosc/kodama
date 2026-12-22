<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import {
    DEDICATED_IDENTITY,
    MAIN_IDENTITY,
    PLUMAGES,
    POSES,
    WORKING_COLORS,
    type AgentIdentity,
    type AgentMark,
    type AgentPlumage,
    type AgentPose,
  } from '../model/avatar.js'
  import AgentAvatar from './AgentAvatar.svelte'

  const research: AgentIdentity = { color: 'violet', plumage: 'capped', tuft: false }

  const identities: AgentIdentity[] = [
    ...WORKING_COLORS.map((color) => ({ ...research, color })),
    MAIN_IDENTITY,
    DEDICATED_IDENTITY,
  ]

  const plumageLabels: Record<AgentPlumage, string> = {
    capped: 'Colored cap, white face',
    longTailedTit: 'White all over, colored back',
    chick: 'Soft color all over, pale belly',
    whitehead: 'White head, colored breast',
    barnOwl: 'Heart-shaped white face',
  }

  const poseEvents: Record<AgentPose, string> = {
    idle: 'Idle: breathes, blinks, sways its tail',
    listen: 'The user is typing: leans toward the input',
    work: 'tool_execution_start: looks through the lens',
    write: 'message_update: writes with the pen',
    happy: 'A tool or submission finished: jumps once',
    live: 'A reply arrived: waves, with the blue badge',
    tilt: 'A submission is unanswered: tilts, with ?',
    surprised: 'Cancelled: wide eyes and a hop, with !',
    stretch: 'An alarm fired or the agent resumed',
    worried: 'No credentials: fidgets, with the red badge',
    error: 'Failed: × eyes, with the red badge',
    sleep: 'Waiting for an alarm: its birdhouse, with z',
    paused: 'Lifecycle paused: a gray birdhouse, still',
  }

  const poseMarks: Partial<Record<AgentPose, AgentMark>> = { tilt: '?', surprised: '!' }

  const { Story } = defineMeta({
    title: 'Kodama/AgentAvatar',
    component: AgentAvatar,
    tags: ['autodocs'],
    args: { ...research, pose: 'idle', size: 72, badge: true, label: 'research' },
    argTypes: {
      color: { control: 'select', options: [...WORKING_COLORS, 'ink', 'system'] },
      plumage: { control: 'select', options: PLUMAGES },
      tuft: { control: 'boolean' },
      pose: { control: 'select', options: POSES },
      prop: { control: 'select', options: [undefined, null, 'lens', 'pen', 'letter'] },
      mark: { control: 'inline-radio', options: [undefined, '?', '!'] },
      size: { control: 'inline-radio', options: [20, 32, 36, 40, 56, 72] },
      badge: { control: 'boolean' },
    },
    parameters: {
      docs: {
        description: {
          component:
            'The agent’s face: a small bird in a circle tinted with its color. Color, plumage, and tuft say who; pose and motion say what it is doing now, and each motion matches a real event. While it waits for an alarm or is paused, the circle shows its birdhouse instead. The avatar looks exactly the same in light and dark. Under reduced motion it holds still and the pose alone carries the state.',
        },
      },
    },
  })
</script>

<Story name="Default" />

<Story
  name="Poses"
  asChild
  parameters={{
    docs: {
      description: {
        story:
          'Every pose at 56px with the event that brings it on. `work` and `write` hold their prop by default, so they show no badge.',
      },
    },
  }}
>
  <ul class="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-x-6 gap-y-5">
    {#each POSES as pose (pose)}
      <li class="flex items-center gap-3">
        <AgentAvatar
          {...research}
          {pose}
          mark={poseMarks[pose]}
          size={56}
          label={`research: ${pose}`}
        />
        <span class="flex flex-col">
          <code class="mono-xs">{pose}</code>
          <span class="text-xs text-muted-foreground">{poseEvents[pose]}</span>
        </span>
      </li>
    {/each}
    <li class="flex items-center gap-3">
      <AgentAvatar {...research} prop="letter" size={56} label="research: idle with a letter" />
      <span class="flex flex-col">
        <code class="mono-xs">idle + letter</code>
        <span class="text-xs text-muted-foreground">contact_agent: holds a letter to deliver</span>
      </span>
    </li>
  </ul>
</Story>

<Story
  name="Colors"
  asChild
  parameters={{
    docs: {
      description: {
        story:
          'The 11 working colors follow the hue circle. `ink` is reserved for the main agent and `system` for dedicated agents. Each is shown awake and asleep in its birdhouse, whose darker sides keep the same hue.',
      },
    },
  }}
>
  <ul class="flex flex-wrap gap-4">
    {#each identities as identity (identity.color)}
      <li class="flex w-16 flex-col items-center gap-1.5">
        <AgentAvatar {...identity} size={56} label={identity.color} />
        <AgentAvatar {...identity} pose="sleep" size={56} label={`${identity.color} asleep`} />
        <code class="mono-xs text-muted-foreground">{identity.color}</code>
      </li>
    {/each}
  </ul>
</Story>

<Story
  name="Plumages"
  asChild
  parameters={{
    docs: {
      description: {
        story:
          'Five plumages, each with and without a tuft, on the 11 working colors: 110 looks. The birdhouse wears the same plumage, so an agent stays recognizable while it sleeps.',
      },
    },
  }}
>
  <ul class="flex flex-wrap gap-6">
    {#each PLUMAGES as plumage, index (plumage)}
      <li class="flex w-40 flex-col items-center gap-2 text-center">
        {#each [false, true] as tuft (tuft)}
          {@const color = WORKING_COLORS[index * 2 + Number(tuft)] ?? 'blue'}
          {@const label = tuft ? `${plumage} with a tuft` : plumage}
          <div class="flex items-center gap-2">
            <AgentAvatar {color} {plumage} {tuft} size={72} {label} />
            <AgentAvatar
              {color}
              {plumage}
              {tuft}
              pose="sleep"
              size={36}
              label={`${label} asleep`}
            />
            <AgentAvatar {color} {plumage} {tuft} size={20} label={`${label} at 20px`} />
          </div>
        {/each}
        <code class="mono-xs">{plumage}</code>
        <span class="text-xs text-muted-foreground">{plumageLabels[plumage]}</span>
      </li>
    {/each}
  </ul>
</Story>

<Story
  name="Plumage poses"
  asChild
  parameters={{ docs: { description: { story: 'Every plumage in every pose.' } } }}
>
  <div class="overflow-x-auto">
    <table class="border-separate border-spacing-2">
      <tbody>
        {#each POSES as pose (pose)}
          <tr>
            <td class="whitespace-nowrap"><code class="mono-xs">{pose}</code></td>
            {#each PLUMAGES as plumage, index (plumage)}
              {#each [false, true] as tuft (tuft)}
                <td>
                  <AgentAvatar
                    color={WORKING_COLORS[index * 2 + Number(tuft)] ?? 'blue'}
                    {plumage}
                    {tuft}
                    {pose}
                    mark={poseMarks[pose]}
                    size={72}
                    label={`${plumage}${tuft ? ' with a tuft' : ''}: ${pose}`}
                  />
                </td>
              {/each}
            {/each}
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
</Story>

<Story
  name="Sizes"
  asChild
  parameters={{
    docs: {
      description: {
        story:
          '72px for the profile panel, 56px for the main agent’s card, 36px for list rows, and 20px inline. At 20px the fine lines, the prop, the mark, and the badge drop out, so the face alone carries the pose.',
      },
    },
  }}
>
  <table class="border-separate border-spacing-x-2 border-spacing-y-3 sm:border-spacing-x-5">
    <tbody>
      {#each ['idle', 'write', 'live', 'tilt', 'sleep'] as const as pose (pose)}
        <tr>
          <td class="whitespace-nowrap"><code class="mono-xs">{pose}</code></td>
          {#each [72, 56, 36, 20] as const as size (size)}
            <td class="align-middle">
              <AgentAvatar
                {...research}
                {pose}
                mark={poseMarks[pose]}
                {size}
                label={`${pose} at ${size}px`}
              />
            </td>
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>
</Story>
