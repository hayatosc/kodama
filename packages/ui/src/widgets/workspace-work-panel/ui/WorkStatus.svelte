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
  import type { WorkStatus } from '@kodama/agents/protocol'

  const statuses = {
    queued: { label: '待機中', icon: Clock, color: 'text-muted-foreground' },
    running: { label: '進行中', icon: LoaderCircle, color: 'text-muted-foreground icon:text-live' },
    waiting_input: {
      label: '質問あり',
      icon: MessageCircleQuestionMark,
      color: 'text-foreground icon:text-live',
    },
    waiting_approval: {
      label: '承認待ち',
      icon: ShieldQuestionMark,
      color: 'text-foreground icon:text-live',
    },
    paused: { label: '一時停止', icon: CirclePause, color: 'text-muted-foreground' },
    completed: { label: '完了', icon: CircleCheck, color: 'text-muted-foreground' },
    failed: { label: '失敗', icon: CircleAlert, color: 'text-destructive' },
    cancelled: { label: '中止', icon: CircleSlash, color: 'text-muted-foreground' },
  } satisfies Record<WorkStatus, { label: string; icon: typeof Clock; color: string }>

  let { status, label }: { status: WorkStatus; label?: string } = $props()
  const current = $derived(statuses[status])
</script>

<span
  class={cn('inline-flex shrink-0 items-center gap-1 font-normal whitespace-nowrap', current.color)}
>
  <current.icon class="size-3.5" aria-hidden="true" />
  {label ?? current.label}
</span>
