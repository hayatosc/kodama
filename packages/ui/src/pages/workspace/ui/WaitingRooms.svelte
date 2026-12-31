<script lang="ts">
  import { resolve } from '$app/paths'
  import { joinFacts } from '#shared/lib/facts.js'
  import { followLink } from '#shared/lib/follow-link.js'
  import { cn } from '#shared/lib/utils.js'
  import { buttonVariants } from '#shared/ui/button/index.js'
  import * as Popover from '#shared/ui/popover/index.js'
  import type { WorkspaceSummary } from '@kodama/agents/protocol'

  let {
    rooms,
    blocked = [],
    onselect,
  }: {
    rooms: readonly WorkspaceSummary[]
    blocked?: readonly string[]
    onselect: (workspaceId: string) => void
  } = $props()

  let open = $state(false)

  const counted = (word: string, count: number | boolean) =>
    count && (count === true ? word : `${word} ${count}`)
  const stateWords = (waiting: number | boolean, working: number | boolean, unread: number) =>
    joinFacts([counted('確認待ち', waiting), counted('返信中', working), counted('未読', unread)])

  const total = $derived(
    stateWords(
      rooms.filter((room) => blocked.includes(room.workspaceId)).length,
      rooms.filter((room) => room.working).length,
      rooms.reduce((sum, room) => sum + room.unreadCount, 0),
    ),
  )
</script>

{#if open || rooms.length > 0}
  <div class="sticky top-0 z-10 mb-2 self-end">
    <Popover.Root bind:open>
      <Popover.Trigger size="sm" variant="secondary" class="rounded-full bg-background">
        ワークスペース{total && `：${total}`}
      </Popover.Trigger>
      <Popover.Content align="end" role="group" aria-label="動きのあるワークスペース" class="w-72">
        <ul class="max-h-56 overflow-y-auto">
          {#each rooms as room (room.workspaceId)}
            <li>
              <a
                href={resolve('/(workspace)/workspaces/[workspaceId]', {
                  workspaceId: room.workspaceId,
                })}
                class={cn(
                  buttonVariants({ variant: 'ghost' }),
                  'h-auto w-full justify-between gap-3 px-2 py-2 text-sm font-normal whitespace-normal',
                )}
                onclick={(event) => followLink(event, () => onselect(room.workspaceId))}
              >
                <span class="line-clamp-2 min-w-0 text-start wrap-anywhere">{room.name}</span>
                <span class="shrink-0 text-xs text-muted-foreground">
                  {stateWords(blocked.includes(room.workspaceId), room.working, room.unreadCount)}
                </span>
              </a>
            </li>
          {:else}
            <li class="p-2 text-sm text-muted-foreground">
              確認待ちや未読の部屋はなくなりました。
            </li>
          {/each}
        </ul>
      </Popover.Content>
    </Popover.Root>
  </div>
{/if}
