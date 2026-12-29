<script lang="ts">
  import { formatFailureReason } from '#shared/api/failure.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import DisconnectedCallout from './DisconnectedCallout.svelte'

  let {
    disconnected,
    settingsError,
    approvalsError,
    reportsError,
    onreload,
  }: {
    disconnected: boolean
    settingsError: boolean
    approvalsError: unknown
    reportsError: unknown
    onreload: () => void
  } = $props()

  const failures = $derived([
    ...(settingsError
      ? [
          {
            title: '設定を読み込めませんでした',
            description: '読み込めるまで、モデルと機能は変更できません。',
          },
        ]
      : []),
    ...(reportsError
      ? [
          {
            title: '記憶の整理結果を読み込めませんでした',
            description: formatFailureReason(reportsError),
          },
        ]
      : []),
    ...(approvalsError
      ? [
          {
            title: '承認待ちの操作を読み込めませんでした',
            description: formatFailureReason(approvalsError),
          },
        ]
      : []),
  ])
  const failure = $derived(
    failures.length > 1
      ? {
          title: '一部の情報を読み込めませんでした',
          description: '自動で読み込み直しています。',
        }
      : failures[0],
  )
</script>

<div role="status" class="flex flex-col gap-3 has-[>div]:mt-3">
  {#if disconnected}
    <DisconnectedCallout />
  {/if}
  {#if failure}
    <Callout.Root variant="destructive">
      <Callout.Title>{failure.title}</Callout.Title>
      <Callout.Description>{failure.description}</Callout.Description>
      <div class="col-start-2 mt-2">
        <Button size="sm" variant="secondary" onclick={() => onreload()}>再読み込み</Button>
      </div>
    </Callout.Root>
  {/if}
</div>
