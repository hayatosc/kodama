<script module lang="ts">
  import { page } from '$app/state'
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import { expect, fn, userEvent, waitFor } from 'storybook/test'
  import {
    parseSettingsHash,
    settingsHash,
    type SettingsRoute,
  } from '#shared/lib/settings-route.js'
  import { Button } from '#shared/ui/button/index.js'
  import { agentConfig, audit } from '#testing/settings-remote.js'
  import {
    agentRows,
    auditPage,
    reauthCredentialRows,
    useSettings,
    type SettingsScenario,
  } from '#testing/settings.js'
  import { ids } from '#testing/workspace.js'
  import SettingsDialog from './SettingsDialog.svelte'

  let workspaceSaves = $state(0)

  /** The mounted query publishes a new version only when read after the simulated save. */
  function pendingWorkspaceSave() {
    useSettings({})
    workspaceSaves = 0
    const query = agentConfig(ids.kodama)
    const initial = query.current
    if (!initial?.config) throw new Error('Missing working agent config')
    const saved = { ...initial, config: { ...initial.config, version: initial.config.version + 1 } }
    let current = $state.raw(initial)
    agentConfig.mockReturnValue({
      ...query,
      get current() {
        return current
      },
      refresh: async () => {
        current = workspaceSaves ? saved : initial
      },
    })
    return () => agentConfig.mockReset()
  }

  /** Two rows per read, with one new entry after a workspace save. */
  function pagedAudit() {
    useSettings({})
    workspaceSaves = 0
    const query = audit({})
    function pageBefore(before = Infinity) {
      const rows = auditPage.entries.slice(workspaceSaves ? 0 : 1).filter((row) => row.seq < before)
      const entries = rows.slice(0, 2)
      return { entries, nextCursor: rows.length > 2 ? (entries.at(-1)?.seq ?? null) : null }
    }
    let first = $state.raw(pageBefore())
    audit.mockImplementation(({ before }) => ({
      ...query,
      get current() {
        return before === undefined ? first : pageBefore(before)
      },
      refresh: async () => {
        first = pageBefore()
      },
    }))
    return () => audit.mockReset()
  }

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
    <SettingsDialog {workspaceSaves} />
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
  name="Leave and restore agent detail"
  asChild
  beforeEach={pendingWorkspaceSave}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas, canvasElement }) => {
    const detail = new URL(page.url.href)
    const editor = await canvas.findByRole('textbox', { name: '設定（JSON）' })
    await userEvent.clear(editor)
    await userEvent.type(editor, 'unsaved')
    await userEvent.click(canvas.getByRole('button', { name: 'アーカイブ' }))
    await canvas.findByRole('alertdialog')

    // The mock URL follows Back and then Forward, as it does in the workspace.
    const outer = canvas.getByRole('dialog', { hidden: true })
    const closed = new Promise((resolve) =>
      outer.addEventListener('close', resolve, { once: true }),
    )
    page.url = new URL('/', detail)
    await closed
    await waitFor(() => expect(canvasElement.querySelector('dialog:modal')).toBeNull())
    const workspace = await canvas.findByRole('button', { name: '設定を開く' })
    workspace.focus()
    await expect(workspace).toHaveFocus()
    const query = agentConfig(ids.kodama)
    const refresh = fn(query.refresh)
    agentConfig.mockClear()
    await agentConfig.withImplementation(
      () => ({ ...query, refresh }),
      async () => {
        page.url = detail
        await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
        await expect(agentConfig).toHaveBeenCalledWith(ids.kodama)
        // The Forward read returned the original version. Only now does the workspace commit.
        workspaceSaves++
        await canvas.findByText(/別の場所でバージョン .* が保存されました/)
        await expect(refresh).toHaveBeenCalledTimes(2)
        await expect(await canvas.findByRole('textbox', { name: '設定（JSON）' })).toHaveValue(
          'unsaved',
        )
      },
    )
    await waitFor(() => expect(canvasElement.querySelectorAll('dialog:modal')).toHaveLength(1))
    await expect(canvasElement.querySelector('dialog[role="alertdialog"]:modal')).toBeNull()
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
          'One credential per provider, with its state, last use, and expiry. Registering a key for a provider replaces its credential; the one it replaced is not listed.',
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
          "Signing in with ChatGPT: open it, then paste the 127.0.0.1:1455 address the browser could not open. The subscription replaces openai's credential.",
      },
    },
  }}
  play={async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'ログイン' }))
    await canvas.findByRole('button', { name: 'ChatGPT を開く' })
  }}
>
  {@render screen()}
</Story>

<Story
  name="Credential needs login"
  asChild
  beforeEach={data({ credentials: reauthCredentialRows })}
  parameters={{
    ...at({ section: 'credentials' }),
    docs: {
      description: {
        story:
          'The openai login stopped refreshing, so the panel asks for a new login; 再ログイン starts the same steps as signing in.',
      },
    },
  }}
>
  {@render screen()}
</Story>

<Story
  name="Revoke a credential"
  asChild
  beforeEach={data()}
  parameters={{
    ...at({ section: 'credentials' }),
    docs: {
      description: {
        story:
          'Revoking asks first and names the agents whose model uses the provider, read when the dialog opens.',
      },
    },
  }}
  play={async ({ canvas }) => {
    const [first] = await canvas.findAllByRole('button', { name: '失効' })
    if (first === undefined) throw new Error('No revoke button')
    await userEvent.click(first)
  }}
>
  {@render screen()}
</Story>

<Story
  name="Revoke impact read failed"
  asChild
  beforeEach={data({ failing: ['credentialCoverage'] })}
  parameters={{
    ...at({ section: 'credentials' }),
    docs: {
      description: {
        story:
          'The agents a revocation reaches could not be read, so the dialog shows the failure with a retry and cannot be confirmed.',
      },
    },
  }}
  play={async ({ canvas }) => {
    const [first] = await canvas.findAllByRole('button', { name: '失効' })
    if (first === undefined) throw new Error('No revoke button')
    await userEvent.click(first)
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

<Story
  name="Restore paged audit after a workspace save"
  asChild
  beforeEach={pagedAudit}
  parameters={at({ section: 'audit' })}
  play={async ({ canvas }) => {
    const auditUrl = new URL(page.url.href)
    const more = () => canvas.findByRole('button', { name: 'さらに読み込む' })
    await userEvent.click(await more())
    await canvas.findByText('credential.put')
    const dialog = canvas.getByRole('dialog')
    const closed = new Promise((resolve) =>
      dialog.addEventListener('close', resolve, { once: true }),
    )
    page.url = new URL('/', auditUrl)
    await closed
    await canvas.findByRole('button', { name: '設定を開く' })
    workspaceSaves++
    page.url = auditUrl
    await canvas.findByText('config.update')
    await expect(canvas.queryByText('credential.put')).toBeNull()
    await expect(canvas.queryByText('agent.pause')).toBeNull()
    await userEvent.click(await more())
    await canvas.findByText('agent.pause')
    await canvas.findByText('credential.put')
    await expect(canvas.getAllByRole('row')).toHaveLength(5)
  }}
>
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
