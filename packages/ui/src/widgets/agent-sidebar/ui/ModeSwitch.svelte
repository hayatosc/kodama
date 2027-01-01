<script lang="ts">
  import GitPullRequest from '@lucide/svelte/icons/git-pull-request'
  import MessageCircle from '@lucide/svelte/icons/message-circle'

  let { reviews, onswitch }: { reviews: boolean; onswitch: () => void } = $props()
  const modes = [
    { reviews: false, label: 'チャット', icon: MessageCircle },
    { reviews: true, label: 'レビュー', icon: GitPullRequest },
  ]
</script>

<div
  role="group"
  aria-label="表示モード"
  class="@container grid min-w-0 flex-1 grid-cols-2 gap-1 rounded-xl bg-foreground/5 p-1"
>
  {#each modes as mode (mode.label)}
    <button
      type="button"
      aria-current={reviews === mode.reviews ? 'true' : undefined}
      class="flex h-8 items-center justify-center gap-1.5 rounded-lg text-sm whitespace-nowrap text-muted-foreground hover:text-foreground aria-current:bg-background aria-current:font-semibold aria-current:text-foreground aria-current:shadow-sm pointer-coarse:h-10"
      onclick={() => {
        if (reviews !== mode.reviews) onswitch()
      }}
    >
      <mode.icon class="size-4 shrink-0" aria-hidden="true" /><span class="@max-[11rem]:sr-only">
        {mode.label}
      </span>
    </button>
  {/each}
</div>
