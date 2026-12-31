<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent, waitFor, within } from 'storybook/test'
  import { Button, buttonVariants } from '../button/index.js'
  import * as Field from '../field/index.js'
  import { Input } from '../input/index.js'
  import { Toaster, toast } from '../toast/index.js'
  import * as Drawer from './index.js'
  import type { ComponentProps } from 'svelte'

  const { Story } = defineMeta({
    title: 'Patterns/Drawer',
    component: Drawer.Root,
    tags: ['autodocs'],
    args: { direction: 'bottom' },
    argTypes: {
      direction: { control: 'inline-radio', options: ['right', 'left', 'bottom', 'top'] },
    },
    parameters: {
      docs: {
        description: {
          component:
            'A modal drawer using Vaul. Set direction on Root. Drag toward the edge, press Escape, click the backdrop or use Close to dismiss it.',
        },
      },
    },
  })
  const secondary = buttonVariants({ variant: 'secondary' })
  const undo = fn()
</script>

{#snippet notifications(args: ComponentProps<typeof Drawer.Root>)}
  <Drawer.Root {...args} autoFocus>
    <Drawer.Trigger class={secondary}>通知の設定</Drawer.Trigger>
    <Drawer.Content>
      <Drawer.Header>
        <Drawer.Title class="type-lg">通知の設定</Drawer.Title>
        <Drawer.Description class="text-muted-foreground">
          通知の受け取り方を選べます
        </Drawer.Description>
      </Drawer.Header>
      <Drawer.Footer>
        <Drawer.Close class={secondary}>閉じる</Drawer.Close>
      </Drawer.Footer>
    </Drawer.Content>
  </Drawer.Root>
{/snippet}

<Story name="Default" template={notifications} />

<Story
  name="Dismiss with Escape"
  tags={['!dev', '!autodocs']}
  template={notifications}
  play={async ({ canvas }) => {
    const trigger = canvas.getByRole('button', { name: '通知の設定' })
    await userEvent.click(trigger)
    const dialog = await within(document.body).findByRole('dialog', { name: '通知の設定' })
    await expect(dialog).toBeVisible()
    await userEvent.keyboard('{Escape}')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  }}
/>

<Story name="Edit profile" asChild>
  <Drawer.Root direction="right" autoFocus>
    <Drawer.Trigger class={secondary}>プロフィールを編集</Drawer.Trigger>
    <Drawer.Content class="w-panel">
      <Drawer.Header>
        <Drawer.Title class="type-lg">プロフィールを編集</Drawer.Title>
        <Drawer.Description class="text-muted-foreground">
          変更は保存するまで反映されません
        </Drawer.Description>
      </Drawer.Header>
      <Field.Set class="px-4">
        <Field.Root>
          <Field.Label>表示名</Field.Label>
          <Input name="display-name" value="山田 花子" autocomplete="name" />
        </Field.Root>
        <Field.Root>
          <Field.Label>メールアドレス</Field.Label>
          <Input name="email" type="email" value="hanako@example.com" autocomplete="email" />
        </Field.Root>
      </Field.Set>
      <Drawer.Footer>
        <Drawer.Close class={secondary}>キャンセル</Drawer.Close>
        <Button>保存</Button>
      </Drawer.Footer>
    </Drawer.Content>
  </Drawer.Root>
</Story>

<Story
  name="Notice over an open drawer"
  asChild
  parameters={{
    docs: {
      description: { story: 'A notice can be used without closing the drawer under it.' },
    },
  }}
  play={async ({ canvas }) => {
    const body = within(document.body)
    await userEvent.click(canvas.getByRole('button', { name: '予約' }))
    const drawer = await body.findByRole('dialog', { name: '予約' })
    await userEvent.click(within(drawer).getByRole('button', { name: '取り消す' }))
    await waitFor(() => expect(document.body).toHaveStyle({ pointerEvents: 'none' }))
    undo.mockClear()
    await userEvent.click(await body.findByText('元に戻す'))
    await expect(undo).toHaveBeenCalledOnce()
    await expect(drawer).toBeVisible()
  }}
>
  <Drawer.Root autoFocus>
    <Drawer.Trigger class={secondary}>予約</Drawer.Trigger>
    <Drawer.Content>
      <Drawer.Header>
        <Drawer.Title class="type-lg">予約</Drawer.Title>
      </Drawer.Header>
      <Drawer.Footer>
        <Button
          onclick={() =>
            toast('予約を取り消しました', { action: { label: '元に戻す', onclick: undo } })
          }
        >
          取り消す
        </Button>
      </Drawer.Footer>
    </Drawer.Content>
  </Drawer.Root>
  <Toaster />
</Story>
