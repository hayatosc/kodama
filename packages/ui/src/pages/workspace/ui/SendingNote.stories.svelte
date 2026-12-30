<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent } from 'storybook/test'
  import SendingNote from './SendingNote.svelte'

  const cancel = fn()
  const { Story } = defineMeta({ title: 'Kodama/SendingNote', component: SendingNote })
</script>

<Story name="Sending" />
<Story
  name="Uploading"
  args={{ sent: 0.426, oncancel: cancel }}
  play={async ({ canvas }) => {
    cancel.mockClear()
    await expect(canvas.getByText('42%')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'やめる' }))
    await expect(cancel).toHaveBeenCalledOnce()
  }}
/>
