<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as RadioGroup from '#shared/ui/radio-group/index.js'
  import {
    ACCESSORIES,
    ACCESSORY_WORDS,
    COLOR_WORDS,
    PLUMAGES,
    PLUMAGE_WORDS,
    WORKING_COLORS,
    type AgentIdentity,
  } from '../model/avatar.js'
  import AgentAvatar from './AgentAvatar.svelte'
  import type { AvatarChoice } from '@kodama/agents/protocol'
  import type { Snippet } from 'svelte'

  let {
    label,
    expanded = $bindable(true),
    actions,
    identity,
    disabled = false,
    onpick,
    class: className,
  }: {
    label?: string
    expanded?: boolean
    actions?: Snippet
    identity: AgentIdentity
    disabled?: boolean
    onpick: (choice: AvatarChoice) => void
    class?: string
  } = $props()

  const id = $props.id()

  const option = 'relative inline-flex rounded-full p-1'
  const ring = cn(
    'absolute inset-0 size-full border-2 border-transparent bg-transparent',
    'before:hidden checked:border-foreground checked:bg-transparent',
  )
</script>

{#if label}
  <div class="flex flex-wrap items-center gap-2">
    <span class="me-auto text-sm font-semibold">{label}</span>
    {@render actions?.()}
    <Button
      type="button"
      variant="secondary"
      size="sm"
      {disabled}
      aria-expanded={expanded}
      onclick={() => (expanded = !expanded)}
    >
      {expanded ? '閉じる' : '変更'}
    </Button>
  </div>
{/if}
<div data-slot="avatar-picker" class={cn('flex items-start gap-4', className)}>
  <AgentAvatar {...identity} size={72} />
  {#if expanded}
    <div class="flex min-w-0 flex-1 flex-col gap-3">
      <div class="flex flex-col gap-1">
        <span id={`${id}-color`} class="text-sm font-semibold">色</span>
        <RadioGroup.Root
          aria-labelledby={`${id}-color`}
          class="flex-row flex-wrap"
          {disabled}
          bind:value={
            () => identity.color,
            (value) => {
              const color = WORKING_COLORS.find((item) => item === value)
              if (color) onpick({ color })
            }
          }
        >
          {#each WORKING_COLORS as color (color)}
            <label class={option} title={COLOR_WORDS[color]}>
              <RadioGroup.Item class={ring} value={color} aria-label={COLOR_WORDS[color]} />
              <span class="size-6 rounded-full" style:background={`var(--agent-${color})`}></span>
            </label>
          {/each}
        </RadioGroup.Root>
      </div>
      <div class="flex flex-col gap-1">
        <span id={`${id}-plumage`} class="text-sm font-semibold">鳥の種類</span>
        <RadioGroup.Root
          aria-labelledby={`${id}-plumage`}
          class="flex-row flex-wrap"
          {disabled}
          bind:value={
            () => identity.plumage,
            (value) => {
              const plumage = PLUMAGES.find((item) => item === value)
              if (plumage) onpick({ plumage })
            }
          }
        >
          {#each PLUMAGES as plumage (plumage)}
            <label class={option} title={PLUMAGE_WORDS[plumage]}>
              <RadioGroup.Item class={ring} value={plumage} aria-label={PLUMAGE_WORDS[plumage]} />
              <AgentAvatar color={identity.color} {plumage} accessory="none" size={36} />
            </label>
          {/each}
        </RadioGroup.Root>
      </div>
      <div class="flex flex-col gap-1">
        <span id={`${id}-accessory`} class="text-sm font-semibold">アクセサリー</span>
        <RadioGroup.Root
          aria-labelledby={`${id}-accessory`}
          class="flex-row flex-wrap"
          {disabled}
          bind:value={
            () => identity.accessory,
            (value) => {
              const accessory = ACCESSORIES.find((item) => item === value)
              if (accessory) onpick({ accessory })
            }
          }
        >
          {#each ACCESSORIES as accessory (accessory)}
            <label class={option} title={ACCESSORY_WORDS[accessory]}>
              <RadioGroup.Item
                class={ring}
                value={accessory}
                aria-label={ACCESSORY_WORDS[accessory]}
              />
              <AgentAvatar
                color={identity.color}
                plumage={identity.plumage}
                {accessory}
                size={36}
              />
            </label>
          {/each}
        </RadioGroup.Root>
      </div>
    </div>
  {/if}
</div>
