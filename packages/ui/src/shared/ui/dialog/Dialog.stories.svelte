<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent, waitFor } from 'storybook/test'
  import { tick } from 'svelte'
  import { on } from 'svelte/events'
  import { Button } from '../button/index.js'
  import { Input } from '../input/index.js'
  import * as KeyboardKey from '../keyboard-key/index.js'
  import { Switch } from '../switch/index.js'
  import DialogContent from './DialogContent.svelte'
  import * as Dialog from './index.js'

  const { Story } = defineMeta({
    title: 'Primitives/Dialog',
    component: DialogContent,
    tags: ['autodocs'],
    parameters: {
      docs: {
        description: {
          component:
            'A window over the page that the user deals with before going back to it, built on the native modal `<dialog>`. The browser makes the page behind it inert, keeps focus inside, and returns focus to the trigger on close. **Trigger** and **Close** use invoker commands (`command="show-modal"`, `command="close"`), and `bind:open` opens and closes it from code. It closes on Esc and on a click on the backdrop; set `closedby="closerequest"` for Esc only, or `"none"` for its buttons only. **Title** names it and **Description** describes it. To confirm an action, use AlertDialog.',
        },
      },
    },
  })

  const closeRequested = fn()
  let slowOpen = $state(false)

  const shortcuts = [
    { keys: ['⌘', 'K'], label: 'コマンドパレットを開く' },
    { keys: ['⌘', 'S'], label: '保存' },
    { keys: ['⌘', 'Z'], label: '元に戻す' },
    { keys: ['Esc'], label: 'ダイアログを閉じる' },
  ]

  const terms = [
    'このサービスは、登録したアカウントごとに提供します。アカウントの情報は正確に保ち、変わったときは速やかに更新してください。',
    'パスワードは本人が管理します。第三者に知られたと思われるときは、すぐに変更してください。',
    '保存したデータは、本人が削除するまで保管します。アカウントを削除すると、30 日後にすべてのデータを消去します。',
    '法令に反する目的や、ほかの利用者の迷惑になる目的では利用できません。',
    '提供内容は予告なく変更することがあります。重要な変更は、事前にメールでお知らせします。',
    '障害やメンテナンスのため、一時的に利用できないことがあります。',
    'この規約に定めのないことは、関係する法令に従います。',
  ]
</script>

<script lang="ts">
  let notifyOpen = $state(false)
  let notifyByMail = $state(true)
  let notifyWeekly = $state(false)
</script>

{#snippet about()}
  <Dialog.Root>
    <Dialog.Trigger>バージョン情報</Dialog.Trigger>
    <Dialog.Content>
      <Dialog.Header>
        <Dialog.Title>Kodama 0.1.0</Dialog.Title>
        <Dialog.Description>11 月 10 日に更新しました</Dialog.Description>
      </Dialog.Header>
    </Dialog.Content>
  </Dialog.Root>
{/snippet}

<Story name="Default" asChild>
  {@render about()}
</Story>

<Story
  name="Reopen before a queued native close event"
  tags={['!dev', '!autodocs']}
  asChild
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'バージョン情報' }))
    const dialog = canvas.getByRole('dialog', { name: 'Kodama 0.1.0' })
    if (!(dialog instanceof HTMLDialogElement)) throw new Error('Expected a native dialog')
    const closed = new Promise<void>((resolve) => {
      on(dialog, 'close', () => resolve(), { once: true })
    })
    dialog.close()
    dialog.showModal()
    await closed
    await tick()
    await expect(dialog.open).toBe(true)
    await userEvent.click(canvas.getByRole('button', { name: '閉じる' }))
    await waitFor(() => expect(dialog.open).toBe(false))
  }}
>
  {@render about()}
</Story>

<Story
  name="Ask a slow owner to close only once"
  asChild
  play={async ({ canvas }) => {
    for (const leave of [
      (_dialog: HTMLDialogElement) =>
        userEvent.click(canvas.getByRole('button', { name: '閉じる' })),
      (dialog: HTMLDialogElement) => dialog.requestClose(),
    ]) {
      closeRequested.mockClear()
      await userEvent.click(canvas.getByRole('button', { name: '設定を開く' }))
      const dialog = await canvas.findByRole('dialog', { name: '設定' })
      if (!(dialog instanceof HTMLDialogElement)) throw new Error('Expected a native dialog')
      const closed = new Promise<void>((resolve) => {
        on(dialog, 'close', () => resolve(), { once: true })
      })
      await leave(dialog)
      await closed
      await new Promise((resolve) => setTimeout(resolve, 200))
      await expect(closeRequested).toHaveBeenCalledOnce()
      await expect(dialog.open).toBe(false)
    }
  }}
>
  <Button onclick={() => (slowOpen = true)}>設定を開く</Button>
  <Dialog.Root
    bind:open={
      () => slowOpen,
      (next) => {
        if (next || !slowOpen) return
        closeRequested()
        setTimeout(() => (slowOpen = false), 100)
      }
    }
  >
    <Dialog.Content>
      <Dialog.Title>設定</Dialog.Title>
    </Dialog.Content>
  </Dialog.Root>
</Story>

<Story name="Keyboard shortcuts" asChild>
  <Dialog.Root>
    <Dialog.Trigger>ショートカットを表示</Dialog.Trigger>
    <Dialog.Content>
      <Dialog.Header>
        <Dialog.Title>キーボードショートカット</Dialog.Title>
        <Dialog.Description>よく使う操作は、キーボードからも行えます</Dialog.Description>
      </Dialog.Header>
      <dl class="flex flex-col gap-2 text-sm">
        {#each shortcuts as shortcut (shortcut.label)}
          <div class="flex items-center justify-between gap-4">
            <dt>{shortcut.label}</dt>
            <dd>
              <KeyboardKey.Group>
                {#each shortcut.keys as key (key)}<KeyboardKey.Root>{key}</KeyboardKey.Root>{/each}
              </KeyboardKey.Group>
            </dd>
          </div>
        {/each}
      </dl>
    </Dialog.Content>
  </Dialog.Root>
</Story>

<Story
  name="With actions"
  asChild
  parameters={{
    docs: {
      description: {
        story:
          'A small form with its actions in the footer: cancel first, then the primary action. The browser focuses the first control on open. `bind:open` lets 保存 close the dialog after saving.',
      },
    },
  }}
>
  <Dialog.Root bind:open={notifyOpen}>
    <Dialog.Trigger>通知を設定</Dialog.Trigger>
    <Dialog.Content>
      <Dialog.Header>
        <Dialog.Title>通知の設定</Dialog.Title>
        <Dialog.Description>どの方法で知らせるかを選びます</Dialog.Description>
      </Dialog.Header>
      <div class="flex flex-col">
        <label class="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-sm">
          メールで知らせる
          <Switch bind:checked={notifyByMail} />
        </label>
        <label class="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-sm">
          週次レポートを受け取る
          <Switch bind:checked={notifyWeekly} />
        </label>
      </div>
      <Dialog.Footer>
        <Dialog.Close>キャンセル</Dialog.Close>
        <Button onclick={() => (notifyOpen = false)}>保存</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
</Story>

<Story
  name="Without the close button"
  asChild
  parameters={{
    docs: {
      description: {
        story:
          '`showCloseButton={false}` removes the × at the top right. Keep a visible way out, such as a Close in the footer.',
      },
    },
  }}
>
  <Dialog.Root>
    <Dialog.Trigger>お知らせを開く</Dialog.Trigger>
    <Dialog.Content showCloseButton={false}>
      <Dialog.Header>
        <Dialog.Title>新しい機能</Dialog.Title>
        <Dialog.Description>
          検索結果を保存して、あとから同じ条件で開けるようになりました。
        </Dialog.Description>
      </Dialog.Header>
      <Dialog.Footer>
        <Dialog.Close variant="primary">わかりました</Dialog.Close>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
</Story>

<Story
  name="Scrollable content"
  asChild
  parameters={{
    docs: {
      description: {
        story:
          'Content taller than the viewport scrolls inside the dialog, and scrolling never moves the page behind it.',
      },
    },
  }}
>
  <Dialog.Root>
    <Dialog.Trigger>利用規約を読む</Dialog.Trigger>
    <Dialog.Content class="w-lg max-w-full">
      <Dialog.Header>
        <Dialog.Title>利用規約</Dialog.Title>
        <Dialog.Description>2026 年 11 月 1 日改定</Dialog.Description>
      </Dialog.Header>
      <ol class="flex list-decimal flex-col gap-3 ps-5 text-sm/6">
        {#each [...terms, ...terms] as term, index (index)}
          <li>{term}</li>
        {/each}
      </ol>
      <Dialog.Footer>
        <Dialog.Close variant="primary">同意して閉じる</Dialog.Close>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
</Story>

<Story
  name="Large with panes"
  asChild
  parameters={{
    docs: {
      description: {
        story:
          '`presentation="large"` drops the padding and the 400px width for a window with its own panes, like the settings: a 1152 × 720px window from `md` (never closer than 2rem to the viewport), and the whole screen on a phone. Each pane scrolls by itself.',
      },
    },
  }}
>
  <Dialog.Root>
    <Dialog.Trigger>設定を開く</Dialog.Trigger>
    <Dialog.Content presentation="large" class="open:flex-row">
      <nav
        aria-label="設定の項目"
        class="flex w-56 shrink-0 flex-col gap-1 border-e bg-sidebar p-3"
      >
        <Dialog.Title class="px-3 pt-1 pb-3 font-semibold">設定</Dialog.Title>
        <Button variant="ghost" class="justify-start" aria-current="true">一般</Button>
        <Button variant="ghost" class="justify-start">通知</Button>
      </nav>
      <div class="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-6 text-sm/6">
        {#each terms as term (term)}
          <p>{term}</p>
        {/each}
      </div>
    </Dialog.Content>
  </Dialog.Root>
</Story>

<Story
  name="Content arrives with the first opening"
  asChild
  play={async ({ canvas, canvasElement }) => {
    await expect(canvasElement.querySelector('input')).toBeNull()
    await userEvent.click(canvas.getByRole('button', { name: '名前を変更' }))
    const input = await canvas.findByRole('textbox', { name: '新しい名前' })
    await waitFor(() => expect(input).toHaveFocus())
    await userEvent.type(input, '調査')
    await userEvent.click(canvas.getByRole('button', { name: '閉じる' }))
    await waitFor(() => expect(input).not.toBeVisible())
    await userEvent.click(canvas.getByRole('button', { name: '名前を変更' }))
    await expect(input).toHaveValue('調査')
  }}
>
  <Dialog.Root>
    <Dialog.Trigger>名前を変更</Dialog.Trigger>
    <Dialog.Content>
      <Dialog.Header>
        <Dialog.Title>名前を変更</Dialog.Title>
      </Dialog.Header>
      <Input aria-label="新しい名前" />
    </Dialog.Content>
  </Dialog.Root>
</Story>
