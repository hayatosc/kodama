<script lang="ts">
  import CircleAlert from '@lucide/svelte/icons/circle-alert'
  import CircleCheck from '@lucide/svelte/icons/circle-check'
  import CirclePause from '@lucide/svelte/icons/circle-pause'
  import CircleSlash from '@lucide/svelte/icons/circle-slash'
  import Clock from '@lucide/svelte/icons/clock'
  import LoaderCircle from '@lucide/svelte/icons/loader-circle'
  import MessageCircleQuestionMark from '@lucide/svelte/icons/message-circle-question-mark'
  import ShieldQuestionMark from '@lucide/svelte/icons/shield-question-mark'
  import { cn } from '#shared/lib/utils.js'
  import { WORK_STATUS_LABELS } from '../model/work-view.js'
  import type { WorkStatus } from '@kodama/agents/protocol'

  let { status, label }: { status: WorkStatus; label?: string | undefined } = $props()

  const waiting = 'text-foreground icon:text-live'
  const quiet = 'text-muted-foreground'
  const looks = {
    queued: { icon: Clock, color: quiet },
    running: { icon: LoaderCircle, color: 'text-muted-foreground icon:text-live' },
    waiting_input: { icon: MessageCircleQuestionMark, color: waiting },
    waiting_approval: { icon: ShieldQuestionMark, color: waiting },
    paused: { icon: CirclePause, color: quiet },
    completed: { icon: CircleCheck, color: quiet },
    failed: { icon: CircleAlert, color: 'text-destructive' },
    cancelled: { icon: CircleSlash, color: quiet },
  } satisfies Record<WorkStatus, { icon: typeof Clock; color: string }>
  const look = $derived(looks[status])
</script>

<span
  class={cn('inline-flex shrink-0 items-center gap-1 font-normal whitespace-nowrap', look.color)}
>
  <look.icon class="size-3.5" aria-hidden="true" />
  {label ?? WORK_STATUS_LABELS[status]}
</span>
