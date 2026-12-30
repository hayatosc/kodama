<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, screen, userEvent, waitFor, within } from 'storybook/test'
  import { tick } from 'svelte'
  import { Button } from '../button/index.js'
  import * as Dialog from '../dialog/index.js'
  import { Toaster, toast } from './index.js'

  const { Story } = defineMeta({
    title: 'Patterns/Toast',
    component: Toaster,
    tags: ['autodocs'],
    parameters: {
      docs: {
        description: {
          component:
            'A notification about the result of an action or an event, for information the user can afford to miss. `toast(title, options)` adds one, and the one `Toaster` on the page shows it in a region named 通知, in a manual popover that nothing closes but its own buttons. A success toast closes after 4 seconds. Any other stays until it is closed unless given a `duration`, which pauses while it has focus or the pointer. It is announced with `ariaNotify` (only its text, with a note when it has an action) and never takes focus; closing a focused toast moves focus to the next toast, or back to where it was. Every dialog has a Toaster of its own, so a toast raised while one is open appears above it, and moves to the page when the dialog closes first. Anything urgent belongs in a Callout or a Dialog, and an action in a toast must also be available elsewhere.',
        },
      },
    },
  })

  const undo = fn()
</script>

<script lang="ts">
  let confirming = $state(true)
  let confirmOpen = $state(false)

  async function confirm(): Promise<void> {
    confirmOpen = false
    await tick()
    toast('失効させました', { variant: 'success' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    confirming = false
  }
</script>

<Story name="Default" asChild>
  <div>
    <Button variant="secondary" onclick={() => toast('設定を保存しました')}>保存</Button>
    <Toaster />
  </div>
</Story>

<Story name="Variants" asChild>
  <div class="flex flex-wrap gap-2">
    <Button variant="secondary" onclick={() => toast('設定を保存しました')}>通知</Button>
    <Button
      variant="secondary"
      onclick={() =>
        toast('アップロードが完了しました', {
          description: 'report.pdf を「資料」フォルダに追加しました',
          variant: 'success',
        })
      }
    >
      成功
    </Button>
    <Button
      variant="secondary"
      onclick={() =>
        toast('送信できませんでした', {
          description: 'ネットワークに接続してから、もう一度お試しください',
          variant: 'destructive',
        })
      }
    >
      エラー
    </Button>
    <Toaster />
  </div>
</Story>

<Story
  name="With action"
  asChild
  parameters={{
    docs: {
      description: {
        story:
          'A shortcut to an action that is also on the page, here undoing an archive. The announcement ends with 操作があります.',
      },
    },
  }}
>
  <div>
    <Button
      variant="secondary"
      onclick={() =>
        toast('スレッドをアーカイブしました', {
          action: { label: '元に戻す', onclick: undo },
        })
      }
    >
      アーカイブ
    </Button>
    <Toaster />
  </div>
</Story>

<Story
  name="Auto dismiss"
  asChild
  parameters={{
    docs: {
      description: {
        story:
          'For frequent, low-importance events only: the toast closes after five seconds, but not while it has focus or the pointer.',
      },
    },
  }}
>
  <div>
    <Button variant="secondary" onclick={() => toast('コピーしました', { duration: 5000 })}>
      コピー
    </Button>
    <Toaster />
  </div>
</Story>

<Story
  name="Raised inside a dialog"
  asChild
  parameters={{
    docs: {
      description: {
        story:
          'The toast appears above the open dialog, and stays on the page when the dialog closes.',
      },
    },
  }}
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'ダイアログを開く' }))
    const dialog = await canvas.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await within(dialog).findByText('下書きを保存できませんでした')
    await userEvent.click(within(dialog).getAllByRole('button', { name: '閉じる' })[0]!)
    const region = await canvas.findByRole('region', { name: '通知' })
    await waitFor(() => expect(region).toHaveTextContent('下書きを保存できませんでした'))
    await userEvent.click(within(region).getByRole('button', { name: '通知を閉じる' }))
  }}
>
  <div>
    <Dialog.Root>
      <Dialog.Trigger>ダイアログを開く</Dialog.Trigger>
      <Dialog.Content>
        <Dialog.Header>
          <Dialog.Title>下書きを保存</Dialog.Title>
          <Dialog.Description>保存すると、開いたまま通知が表示されます</Dialog.Description>
        </Dialog.Header>
        <Dialog.Footer>
          <Dialog.Close>閉じる</Dialog.Close>
          <Button onclick={() => toast('下書きを保存できませんでした', { variant: 'destructive' })}>
            保存
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
    <Toaster />
  </div>
</Story>

<Story
  name="Raised while a confirmation closes"
  asChild
  parameters={{
    docs: {
      description: {
        story:
          'The confirmation is still closing, and is then removed, when its result arrives. The toast appears at once.',
      },
    },
  }}
  play={async ({ canvas }) => {
    confirming = true
    await userEvent.click(canvas.getByRole('button', { name: '失効' }))
    const action = await screen.findByRole('button', { name: '失効する' })
    action.closest('dialog')?.animate({ opacity: [1, 1] }, 1000)
    await userEvent.click(action)
    const region = await canvas.findByRole('region', { name: '通知' })
    await waitFor(() => expect(region).toHaveTextContent('失効させました'))
    await userEvent.click(canvas.getByRole('button', { name: '通知を閉じる' }))
  }}
>
  <div>
    <Button variant="secondary" onclick={() => (confirmOpen = true)}>失効</Button>
    {#if confirming}
      <Dialog.Root bind:open={confirmOpen}>
        <Dialog.Content>
          <Dialog.Header><Dialog.Title>失効させますか？</Dialog.Title></Dialog.Header>
          <Dialog.Footer>
            <Button onclick={() => void confirm()}>失効する</Button>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Root>
    {/if}
    <Toaster />
  </div>
</Story>
