<script lang="ts">
  import Unplug from '@lucide/svelte/icons/unplug'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'

  let {
    disconnected,
    settingsError,
    approvalsError,
    reportsError,
    onreloadreports,
    onreloadsettings,
    onreloadapprovals,
  }: {
    disconnected: boolean
    settingsError: boolean
    approvalsError: unknown
    reportsError: unknown
    onreloadreports: () => void
    onreloadsettings: () => void
    onreloadapprovals: () => void
  } = $props()
</script>

<div role="status" class="flex flex-col gap-3 has-[>div]:mt-3">
  {#if disconnected}
    <Callout.Root>
      <Unplug aria-hidden="true" />
      <Callout.Title>会話の更新が途切れています</Callout.Title>
      <Callout.Description>再接続を待っています。</Callout.Description>
    </Callout.Root>
  {/if}
  {#if settingsError}
    <Callout.Root variant="destructive">
      <Callout.Title>設定を読み込めませんでした</Callout.Title>
      <Callout.Description>読み込めるまで、モデルと機能は変更できません。</Callout.Description>
      <div class="col-start-2 mt-2">
        <Button size="sm" variant="secondary" onclick={() => onreloadsettings()}>再読み込み</Button>
      </div>
    </Callout.Root>
  {/if}
  {#if reportsError}
    <Callout.Root variant="destructive">
      <Callout.Title>記憶の整理結果を読み込めませんでした</Callout.Title>
      <Callout.Description>{formatFailureReason(reportsError)}</Callout.Description>
      <div class="col-start-2 mt-2">
        <Button size="sm" variant="secondary" onclick={() => onreloadreports()}>再読み込み</Button>
      </div>
    </Callout.Root>
  {/if}
  {#if approvalsError}
    <Callout.Root variant="destructive">
      <Callout.Title>承認待ちの操作を読み込めませんでした</Callout.Title>
      <Callout.Description>{formatFailureReason(approvalsError)}</Callout.Description>
      <div class="col-start-2 mt-2">
        <Button size="sm" variant="secondary" onclick={() => onreloadapprovals()}>
          再読み込み
        </Button>
      </div>
    </Callout.Root>
  {/if}
</div>
