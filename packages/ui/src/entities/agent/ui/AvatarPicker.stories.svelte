<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent } from 'storybook/test'
  import { MAIN_IDENTITY, avatarFrom, type AgentIdentity } from '../model/avatar.js'
  import AvatarPicker from './AvatarPicker.svelte'

  const { Story } = defineMeta({
    title: 'Kodama/AvatarPicker',
    component: AvatarPicker,
    tags: ['autodocs'],
    parameters: {
      docs: {
        description: {
          component:
            'Chooses an agent’s look: its color, its plumage, and its accessory. The options show the look they lead to. The parent owns the choice and receives only the part that changed.',
        },
      },
    },
  })
</script>

<script lang="ts">
  let worker: AgentIdentity = $state(avatarFrom('research'))
  let main: AgentIdentity = $state(MAIN_IDENTITY)
</script>

<Story
  name="Default"
  asChild
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('radio', { name: '空色' }))
    await userEvent.click(canvas.getByRole('radio', { name: 'シマエナガ' }))
    await userEvent.click(canvas.getByRole('radio', { name: '博士帽' }))
    await expect(worker).toEqual({
      color: 'sky',
      plumage: 'longTailedTit',
      accessory: 'mortarboard',
    })
    await expect(canvas.getByRole('radio', { name: '博士帽' })).toBeChecked()
  }}
>
  <AvatarPicker
    class="max-w-md"
    identity={worker}
    onpick={(choice) => (worker = { ...worker, ...choice })}
  />
</Story>

<Story
  name="Main agent"
  asChild
  parameters={{
    docs: { description: { story: 'The main agent’s ink is not one of the offered colors.' } },
  }}
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('radio', { name: 'ベレー帽' }))
    await expect(main).toEqual({ ...MAIN_IDENTITY, accessory: 'beret' })
  }}
>
  <AvatarPicker
    class="max-w-md"
    identity={main}
    onpick={(choice) => (main = { ...main, ...choice })}
  />
</Story>

<Story
  name="Disabled"
  args={{ identity: avatarFrom('research'), disabled: true, onpick: () => {} }}
/>
