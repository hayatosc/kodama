<script module lang="ts">
  import { page } from '$app/state'
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import { userEvent, within } from 'storybook/test'
  import {
    parseSettingsHash,
    settingsHash,
    type SettingsRoute,
  } from '#shared/lib/settings-route.js'
  import { Button } from '#shared/ui/button/index.js'
  import { agentRows, useSettings, type SettingsScenario } from '#testing/settings.js'
  import { ids } from '#testing/workspace.js'
  import SettingsDialog from './SettingsDialog.svelte'

  const viewports = {
    desktop: { name: 'Desktop', styles: { width: '1440px', height: '900px' }, type: 'desktop' },
    phone: { name: 'Phone', styles: { width: '375px', height: '760px' }, type: 'mobile' },
  } as const

  /** Open the dialog at `route` and let its own moves change the mock page's URL. */
  function at(route: SettingsRoute) {
    return {
      sveltekit_experimental: {
        state: { page: { url: new URL(`/${settingsHash(route)}`, location.href) } },
        navigation: {
          goto: (url: string, options?: { state?: App.PageState }) => {
            page.url = new URL(url, location.href)
            page.state = options?.state ?? {}
          },
        },
      },
    }
  }

  /** Answer the dialog's reads with the default data, changed by `change`. */
  function data(change: Partial<SettingsScenario> = {}) {
    return () => useSettings(change)
  }

  const { Story } = defineMeta({
    title: 'Screens/SettingsDialog',
    component: SettingsDialog,
    parameters: {
      layout: 'fullscreen',
      viewport: { options: viewports },
      docs: {
        description: {
          component:
            'The operator’s settings in a modal over the workspace, open while the URL fragment is `#settings…`: agents and their configuration versions, credentials, usage, audit, and the consistency report. The navigation sits beside the section from 768px; below that the dialog fills the screen and shows one of them at a time. The stories answer the remote functions in `api/settings.remote.ts` with the mock data in `#testing/settings.js`; commands succeed after 400ms.',
        },
      },
    },
  })
</script>

{#snippet screen()}
  <div class="flex h-dvh items-center justify-center">
    {#if parseSettingsHash(page.url.hash) === undefined}
      <Button
        variant="secondary"
        onclick={() => (page.url = new URL(`/${settingsHash({})}`, location.href))}
      >
        設定を開く
      </Button>
    {/if}
    <SettingsDialog />
  </div>
{/snippet}

<Story
  name="Agents"
  asChild
  beforeEach={data()}
  parameters={{
    ...at({ section: 'agents' }),
    docs: {
      description: {
        story:
          'Every registry row with its status, and the versions it asked for and has applied; a row opens the agent.',
      },
    },
  }}
>
  {@render screen()}
</Story>

<Story
  name="Agent detail"
  asChild
  beforeEach={data()}
  parameters={{
    ...at({ section: 'agents', agentId: ids.kodama }),
    docs: {
      description: {
        story:
          'One agent: its name and slug, lifecycle actions, the settings as JSON, and its versions, any of which it can roll back to.',
      },
    },
  }}
>
  {@render screen()}
</Story>

<Story
  name="Agent pending"
  asChild
  beforeEach={data()}
  parameters={at({ section: 'agents', agentId: ids.research })}
>
  {@render screen()}
</Story>

<Story
  name="Agent deleting"
  asChild
  beforeEach={data()}
  parameters={{
    ...at({ section: 'agents', agentId: ids.mailer }),
    docs: {
      description: {
        story: 'An agent being deleted has no settings left to edit, only when it is purged.',
      },
    },
  }}
>
  {@render screen()}
</Story>

<Story
  name="Credentials"
  asChild
  beforeEach={data()}
  parameters={{
    ...at({ section: 'credentials' }),
    docs: {
      description: {
        story:
          'Each credential with its kind, state, and the agents it reaches; a subscription that failed to refresh asks for a new login.',
      },
    },
  }}
>
  {@render screen()}
</Story>

<Story
  name="Subscription login"
  asChild
  beforeEach={data()}
  parameters={{
    ...at({ section: 'credentials' }),
    docs: {
      description: {
        story:
          'Signing in with ChatGPT: open it, then paste the 127.0.0.1:1455 address the browser could not open. 再ログイン on a credential that needs it starts the same steps, and the new credential takes over its agents.',
      },
    },
  }}
  play={async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'ChatGPT でログイン' }))
    await canvas.findByRole('button', { name: 'ChatGPT を開く' })
  }}
>
  {@render screen()}
</Story>

<Story
  name="Unassign from a pending agent"
  asChild
  beforeEach={data()}
  parameters={{
    ...at({ section: 'credentials' }),
    docs: {
      description: {
        story:
          'research has a version it has not applied, so its older version may still use the key. Unassigning the key from it asks first, since the agent would lose the key at once.',
      },
    },
  }}
  play={async ({ canvas }) => {
    // The revoked key's only target is research, which its select shows.
    await canvas.findAllByRole('button', { name: '解除' })
    const row = (await canvas.findAllByRole('row')).find(
      (each) => each.querySelector('select')?.value === ids.research,
    )
    if (row === undefined) throw new Error('No row targeting research')
    await userEvent.click(within(row).getByRole('button', { name: '解除' }))
  }}
>
  {@render screen()}
</Story>

<Story
  name="Credential targets read failed"
  asChild
  beforeEach={data({ failing: ['credentialCoverage'] })}
  parameters={{
    ...at({ section: 'credentials' }),
    docs: {
      description: {
        story:
          'A credential that can no longer be assigned is offered only to the agents that still select it or hold its grant. When those cannot be read, its row says so with a retry, instead of looking like a credential no agent holds.',
      },
    },
  }}
>
  {@render screen()}
</Story>

<Story
  name="Credential agents read failed"
  asChild
  beforeEach={data({ failing: ['adminAgents'] })}
  parameters={{
    ...at({ section: 'credentials' }),
    docs: {
      description: {
        story:
          'The agent list could not be read. Each row says its targets cannot be shown rather than 割り当て先なし, since the credential may still reach agents; the retry is at the top.',
      },
    },
  }}
>
  {@render screen()}
</Story>

<Story name="Usage" asChild beforeEach={data()} parameters={at({ section: 'usage' })}>
  {@render screen()}
</Story>

<Story
  name="Usage incomplete"
  asChild
  beforeEach={data({ usageIncomplete: true })}
  parameters={{
    ...at({ section: 'usage' }),
    docs: {
      description: {
        story: 'Some agents have not reported their latest usage yet, so the totals are low.',
      },
    },
  }}
>
  {@render screen()}
</Story>

<Story name="Audit" asChild beforeEach={data()} parameters={at({ section: 'audit' })}>
  {@render screen()}
</Story>

<Story name="Consistency" asChild beforeEach={data()} parameters={at({ section: 'consistency' })}>
  {@render screen()}
</Story>

<Story
  name="Consistency not run"
  asChild
  beforeEach={data({ consistency: null })}
  parameters={at({ section: 'consistency' })}
>
  {@render screen()}
</Story>

<Story
  name="No agents"
  asChild
  beforeEach={data({ agents: agentRows.filter((row) => row.kind === 'dedicated') })}
  parameters={at({ section: 'agents' })}
>
  {@render screen()}
</Story>

<Story
  name="Read failed"
  asChild
  beforeEach={data({ failing: ['adminAgents', 'credentials'] })}
  parameters={{
    ...at({ section: 'agents' }),
    docs: {
      description: { story: 'A read that fails shows the server’s message and a retry.' },
    },
  }}
>
  {@render screen()}
</Story>

<Story
  name="Phone navigation"
  asChild
  beforeEach={data()}
  globals={{ viewport: { value: 'phone', isRotated: false } }}
  parameters={{
    ...at({}),
    docs: {
      description: {
        story: 'Below 768px the dialog fills the screen and opens on its navigation alone.',
      },
    },
  }}
>
  {@render screen()}
</Story>

<Story
  name="Phone section"
  asChild
  beforeEach={data()}
  globals={{ viewport: { value: 'phone', isRotated: false } }}
  parameters={at({ section: 'credentials' })}
>
  {@render screen()}
</Story>

<Story
  name="Phone agent detail"
  asChild
  beforeEach={data()}
  globals={{ viewport: { value: 'phone', isRotated: false } }}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
>
  {@render screen()}
</Story>
