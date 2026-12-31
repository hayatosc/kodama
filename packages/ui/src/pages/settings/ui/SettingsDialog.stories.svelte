<script module lang="ts">
  import { page } from '$app/state'
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fireEvent, fn, userEvent, waitFor, within } from 'storybook/test'
  import { tick } from 'svelte'
  import { on } from 'svelte/events'
  import {
    parseSettingsHash,
    settingsHash,
    type SettingsRoute,
  } from '#shared/config/settings-route.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Toaster } from '#shared/ui/toast/index.js'
  import {
    adminAgents,
    agentConfig,
    applyAgentPreset,
    audit,
    addMcpServer,
    beginMcpOAuth,
    launchMcpAuthorization,
    cancelMcpOAuth,
    consistency,
    credentials,
    disconnectMcpCredential,
    finishSubscriptionLogin,
    startSubscriptionLogin,
    mainAgentState,
    mcpCatalog,
    mcpServerDetail,
    moveAgent,
    providerCatalog,
    readCredentials,
    readUsagePage,
    registerCredential,
    renameAgent,
    rollbackConfig,
    runConsistency,
    setAgentAvatar,
    setProviderSearchModel,
    syncMcpServer,
    usage,
    writeConfig,
    revokeReviewedCredential,
  } from '#testing/settings-remote.js'
  import {
    agentRows,
    auditPage,
    consistencyReport,
    credentialIds,
    credentialRows,
    mcpIds,
    mcpServerDetails,
    mcpServerRows,
    mcpServerSummaries,
    reauthCredentialRows,
    refusal,
    scenario,
    useSettings,
    usagePage,
    type SettingsScenario,
  } from '#testing/settings.js'
  import { ids } from '#testing/workspace.js'
  import './panels.js'
  import SettingsDialog from './SettingsDialog.svelte'
  import type { AgentSummary, UsageQuery } from '@kodama/agents/protocol'

  let polled = $state.raw<AgentSummary[]>()

  function observedKodama() {
    return polled?.find((row) => row.agentId === ids.kodama)
  }

  function pollChange(id: string, changes: Partial<AgentSummary>) {
    polled = (polled ?? agentRows).map((row) => (row.agentId === id ? { ...row, ...changes } : row))
  }
  let workspaceSaves = $state(0)

  let nextRead: (() => Promise<void>) | undefined

  function holdNextRead() {
    const { promise, resolve } = Promise.withResolvers<void>()
    const waiting = fn(() => promise)
    nextRead = waiting
    return { waiting, release: resolve }
  }

  function deliver(): Promise<void> | undefined {
    const wait = nextRead
    nextRead = undefined
    return wait?.()
  }

  const credentialChanged = fn()
  const configChanged = fn()
  const registryChanged = fn()

  async function approveReplacement(canvas: ReturnType<typeof within>, trigger: string) {
    await userEvent.click(canvas.getByRole('button', { name: trigger }))
    const dialog = await canvas.findByRole('alertdialog', { name: /置き換えますか/ })
    await userEvent.click(within(dialog).getByRole('button', { name: '置き換える' }))
  }

  async function confirmPause(canvas: ReturnType<typeof within>, trigger: HTMLElement) {
    const dialog = () => canvas.findByRole('alertdialog', { name: 'Kodama を一時停止しますか？' })
    await userEvent.click(trigger)
    await expect(await dialog()).toHaveAccessibleDescription(
      /実行中の処理を止め、待機中の入力を取り下げます。再開しても/,
    )
    within(await dialog())
      .getByRole('button', { name: 'キャンセル' })
      .click()
    trigger.click()
    await new Promise((resolve) => setTimeout(resolve, 200))
    await expect(moveAgent).not.toHaveBeenCalled()
    await userEvent.click(within(await dialog()).getByRole('button', { name: '一時停止' }))
    await waitFor(() =>
      expect(moveAgent.mock.calls).toEqual([[{ agentId: ids.kodama, action: 'pause' }]]),
    )
  }

  function pendingRegistration() {
    const { promise, resolve } = Promise.withResolvers<void>()
    registerCredential.mockImplementationOnce(async () => {
      await promise
      const [credential] = credentialRows
      if (!credential) throw new Error('Missing credential')
      return credential
    })
    return resolve
  }

  function changingCredentials() {
    useSettings({})
    const query = credentials()
    let rows = credentialRows
    let visible = $state.raw(rows)
    credentials.mockReturnValue({
      ...query,
      get current() {
        return visible
      },
      refresh: async () => {
        const answer = rows
        await deliver()
        visible = answer
      },
    })
    revokeReviewedCredential.mockImplementationOnce(async ({ credentialId }) => {
      rows = rows.filter((row) => row.credentialId !== credentialId)
      return { credentialId, status: 'revoked', affectedAgents: [] }
    })
    registerCredential.mockImplementationOnce(async ({ provider }) => {
      const template = credentialRows[1]
      if (!template) throw new Error('Missing credential')
      const registered = { ...template, provider, credentialId: crypto.randomUUID() }
      rows = [...rows, registered]
      return registered
    })
    credentialChanged.mockClear()
    return () => {
      credentials.mockReset()
      revokeReviewedCredential.mockReset()
      registerCredential.mockReset()
    }
  }

  function replacedCredential() {
    useSettings({})
    revokeReviewedCredential.mockClear()
    const query = credentials()
    let visible = $state.raw(credentialRows)
    credentials.mockReturnValue({
      ...query,
      get current() {
        return visible
      },
      refresh: async () => {
        visible = scenario.credentials
      },
    })
    return () => credentials.mockReset()
  }

  function versionAfterSave(committed: () => boolean, versions?: () => AgentSummary | undefined) {
    useSettings({})
    const query = agentConfig(ids.kodama)
    const initial = query.current
    if (!initial?.config) throw new Error('Missing working agent config')
    const config = {
      ...initial.config,
      version: initial.config.version + 1,
      settings: { ...initial.config.settings, systemPrompt: 'Updated prompt' },
      comment: 'Workspace save',
    }
    const saved = { ...initial, config, history: [config, ...initial.history] }
    let current = $state.raw(initial)
    agentConfig.mockReturnValue({
      ...query,
      get current() {
        return current
      },
      refresh: async () => {
        const next = committed() ? saved : initial
        const answer = { ...next, agent: { ...next.agent, ...versions?.() } }
        await deliver()
        current = answer
      },
    })
    return () => agentConfig.mockReset()
  }

  const pollListRead = fn()
  const pollDetailRead = fn()

  function observedRegistry() {
    useSettings({})
    polled = agentRows
    pollListRead.mockClear()
    pollDetailRead.mockClear()
    const list = adminAgents()
    const detail = agentConfig(ids.kodama)
    const initial = detail.current
    if (!initial) throw new Error('Missing working agent')
    let rows = $state.raw(agentRows)
    let current = $state.raw(initial)
    adminAgents.mockReturnValue({
      ...list,
      get current() {
        return rows
      },
      refresh: async () => {
        pollListRead()
        rows = polled ?? []
      },
    })
    agentConfig.mockReturnValue({
      ...detail,
      get current() {
        return current
      },
      refresh: async () => {
        pollDetailRead()
        current = { ...initial, agent: observedKodama() ?? initial.agent }
      },
    })
    return () => {
      polled = undefined
      adminAgents.mockReset()
      agentConfig.mockReset()
    }
  }

  function failedMainRead() {
    useSettings({})
    const initial = mainAgentState()
    let failed = $state(true)
    mainAgentState.mockReturnValue({
      ...initial,
      get current() {
        return failed ? undefined : initial.current
      },
      get error() {
        return failed ? { message: '503' } : undefined
      },
      refresh: async () => {
        failed = false
      },
    })
    return () => mainAgentState.mockReset()
  }

  function loadingRegistry() {
    useSettings({})
    adminAgents.mockReturnValue({ ...adminAgents(), current: undefined })
    return () => {
      adminAgents.mockReset()
    }
  }

  function pendingWorkspaceSave() {
    workspaceSaves = 0
    return versionAfterSave(() => workspaceSaves > 0)
  }

  let configCommitted = false
  function uncertainConfig() {
    configChanged.mockClear()
    writeConfig.mockClear()
    rollbackConfig.mockClear()
    configCommitted = false
    const reset = versionAfterSave(() => configCommitted)
    return () => {
      reset()
      writeConfig.mockReset()
      rollbackConfig.mockReset()
    }
  }

  function changingNames() {
    useSettings({})
    registryChanged.mockClear()
    const query = adminAgents()
    let visible = $state.raw(agentRows)
    adminAgents.mockReturnValue({
      ...query,
      get current() {
        return visible
      },
      refresh: async () => {
        const settled = registryChanged.mock.calls.length
        if (settled)
          visible = agentRows.map((row) =>
            row.agentId === ids.kodama
              ? {
                  ...row,
                  displayName: settled === 1 ? 'Confirmed' : 'More recent',
                  updatedAt: row.updatedAt + settled * 10,
                }
              : row,
          )
        else visible = scenario.agents
      },
    })
    renameAgent.mockClear()
    return () => {
      adminAgents.mockReset()
      renameAgent.mockReset()
    }
  }

  const cleanReport = {
    ...consistencyReport,
    counts: { ...consistencyReport.counts, credential_status: 0, version_drift: 0 },
    findings: [],
  }

  function changingReport() {
    useSettings({ consistency: null })
    const query = consistency()
    let visible = $state.raw<SettingsScenario['consistency']>(null)
    consistency.mockReturnValue({
      ...query,
      get current() {
        return visible
      },
      refresh: async () => {
        visible = scenario.consistency
      },
    })
    return () => consistency.mockReset()
  }

  function consistencyRepair(loseReceipt: boolean) {
    const resetReport = changingReport()
    runConsistency.mockClear()
    registryChanged.mockClear()
    const query = adminAgents()
    let stored = agentRows
    let visible = $state.raw(agentRows)
    adminAgents.mockReturnValue({
      ...query,
      get current() {
        return visible
      },
      refresh: async () => {
        visible = stored
      },
    })
    runConsistency.mockImplementationOnce(async () => {
      stored = agentRows.map((row) =>
        row.agentId === ids.research
          ? { ...row, appliedVersion: row.desiredVersion, pending: false }
          : row,
      )
      scenario.consistency = consistencyReport
      if (loseReceipt) throw new Error('Lost check receipt')
      return consistencyReport
    })
    return () => {
      resetReport()
      adminAgents.mockReset()
      runConsistency.mockReset()
    }
  }

  async function leaveSettings(dialog: HTMLElement): Promise<URL> {
    const url = new URL(page.url.href)
    const closed = new Promise((resolve) => on(dialog, 'close', resolve, { once: true }))
    page.url = new URL('/', url)
    await closed
    return url
  }

  function pagedUsage() {
    useSettings({ usageIncomplete: true })
    const [group] = usagePage(true).groups
    if (!group) throw new Error('Missing usage group')
    const base = group
    function report({ from, groupBy, cursor }: UsageQuery) {
      const incomplete = scenario.usageIncomplete
      const key = `${from}/${groupBy}/${cursor ?? (incomplete ? 'previous' : 'current')}`
      return {
        groups: [{ ...base, key, attempts: incomplete ? 10 : 20 }],
        total: usagePage(incomplete).total,
        nextCursor: !cursor ? 'boundary' : cursor === 'boundary' && incomplete ? 'old tail' : null,
        freshness: usagePage(incomplete).freshness,
      }
    }
    async function readPage(request: UsageQuery) {
      const answer = report(request)
      await deliver()
      return answer
    }
    readUsagePage.mockImplementation(readPage)
    function resource(request: UsageQuery) {
      let current = $state.raw(report(request))
      let pending: ReturnType<typeof Promise.withResolvers<void>> | undefined
      return {
        get current() {
          return current
        },
        error: undefined,
        loading: false,
        refresh: () => {
          pending ??= Promise.withResolvers<void>()
          void readPage(request).then((answer) => {
            current = answer
            pending?.resolve()
            pending = undefined
          })
          return pending.promise
        },
      }
    }
    const cache: Record<string, ReturnType<typeof resource> | undefined> = {}
    usage.mockImplementation((request) => {
      const key = JSON.stringify(request)
      return (cache[key] ??= resource(request))
    })
    return () => {
      usage.mockReset()
      readUsagePage.mockReset()
    }
  }

  function pagedAudit() {
    useSettings({})
    workspaceSaves = 0
    credentialChanged.mockClear()
    const query = audit({})
    function pageBefore(before = Infinity) {
      const rows = auditPage.entries
        .slice(workspaceSaves || credentialChanged.mock.calls.length ? 0 : 1)
        .map((row, i) =>
          credentialChanged.mock.calls.length && !i
            ? { ...row, action: 'credential.put' as const }
            : row,
        )
        .filter((row) => row.seq < before)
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
        const answer = pageBefore()
        await deliver()
        first = answer
      },
    }))
    return () => audit.mockReset()
  }

  const viewports = {
    desktop: { name: 'Desktop', styles: { width: '1440px', height: '900px' }, type: 'desktop' },
    phone: { name: 'Phone', styles: { width: '375px', height: '760px' }, type: 'mobile' },
  } as const

  function at(route: SettingsRoute) {
    return { kodamaPath: `/${settingsHash(route)}` }
  }

  async function showDeviceCode(canvas: ReturnType<typeof within>) {
    startSubscriptionLogin.mockResolvedValueOnce({
      provider: 'github-copilot',
      mode: 'device',
      authorizationUrl: 'https://github.com/login/device',
      userCode: 'COPI-1234',
      login: 'sealed-login',
      expiresAt: Date.now() + 60_000,
    })
    await userEvent.click(await canvas.findByRole('button', { name: 'ログイン' }))
    await canvas.findByText('COPI-1234')
  }

  function data(change: Partial<SettingsScenario> = {}) {
    return () => useSettings(change)
  }

  let changeLinear: (
    server: Partial<(typeof mcpServerRows)[number]>,
    enabledToolIds?: string[],
  ) => void = () => {}

  const { Story } = defineMeta({
    title: 'Screens/SettingsDialog',
    component: SettingsDialog,
    parameters: {
      layout: 'fullscreen',
      viewport: { options: viewports },
      docs: {
        description: {
          component:
            'The operator’s settings in a modal over the main screen, open while the URL fragment is `#settings…`: agents and their configuration versions, credentials, usage, audit, and the consistency report. The navigation sits beside the section from 768px; below that the dialog fills the screen and shows one of them at a time. The stories answer the remote functions in `api/settings.remote.ts` with the mock data in `#testing/settings.js`; commands succeed after 400ms.',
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
    <SettingsDialog
      observedAgents={polled}
      {workspaceSaves}
      oncredentialchange={credentialChanged}
      onconfigchange={configChanged}
      onregistrychange={registryChanged}
    />
    <Toaster />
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
  name="Agents loading"
  asChild
  beforeEach={loadingRegistry}
  parameters={at({ section: 'agents' })}
  play={async ({ canvas }) => {
    await expect(await canvas.findByText('エージェントを読み込んでいます…')).toBeVisible()
    await expect(canvas.queryByText('エージェントはまだいません。')).toBeNull()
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
          'One agent: its name, lifecycle actions, the settings as JSON, and its versions, any of which it can roll back to.',
      },
    },
  }}
>
  {@render screen()}
</Story>

<Story
  name="Edit instructions without changing other settings"
  asChild
  beforeEach={data()}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas }) => {
    const input = () => canvas.findByRole('textbox', { name: 'エージェントへの指示' })
    const advanced = () => canvas.getByRole('button', { name: 'JSON で編集' })
    const simple = () => canvas.getByRole('button', { name: '指示の編集に戻る' })
    const json = () => canvas.getByRole('textbox', { name: '設定（JSON）' })
    await expect(await input()).toBeVisible()
    await expect(canvas.queryByRole('textbox', { name: '設定（JSON）' })).toBeNull()
    await userEvent.click(advanced())
    const original = json()
    if (!(original instanceof HTMLTextAreaElement)) throw new Error('Missing settings')
    const initial = JSON.parse(original.value)
    await userEvent.click(simple())
    const prompt = '調査結果に必ず出典を添えてください。'
    await userEvent.clear(await input())
    await userEvent.type(await input(), prompt)
    await userEvent.click(advanced())
    await expect(json()).toHaveValue(JSON.stringify({ ...initial, systemPrompt: prompt }, null, 2))
    await userEvent.clear(json())
    await expect(simple()).toBeDisabled()
    await expect(canvas.getByRole('button', { name: '新しいバージョンとして保存' })).toBeDisabled()
    await fireEvent.input(json(), { target: { value: JSON.stringify(initial) } })
    await userEvent.click(simple())
    await expect(await input()).toHaveValue(initial.systemPrompt)
  }}
>
  {@render screen()}
</Story>

<Story
  name="Main agent unavailable"
  asChild
  beforeEach={failedMainRead}
  parameters={at({ section: 'agents', agentId: ids.research })}
>
  {@render screen()}
</Story>

<Story
  name="Retry main agent lookup"
  tags={['!dev']}
  asChild
  beforeEach={failedMainRead}
  parameters={at({ section: 'agents', agentId: ids.research })}
  play={async ({ canvas }) => {
    const error = 'メインの設定を読み込めませんでした'
    await expect(await canvas.findByText(error)).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'メインに設定' })).toBeNull()
    await userEvent.click(canvas.getByRole('button', { name: '再読み込み' }))
    await expect(await canvas.findByRole('button', { name: 'メインに設定' })).toBeEnabled()
    await expect(canvas.queryByText(error)).toBeNull()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Keep agent draft across sections"
  tags={['!dev']}
  asChild
  beforeEach={data()}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas }) => {
    const editor = () => canvas.findByRole('textbox', { name: '設定（JSON）' })
    await userEvent.click(await canvas.findByRole('button', { name: 'JSON で編集' }))
    const name = () => canvas.findByRole('textbox', { name: '名前' })
    expect(canvas.queryByRole('textbox', { name: 'スラッグ' })).toBeNull()
    await userEvent.clear(await name())
    await userEvent.type(await name(), 'Unfinished rename')
    await userEvent.clear(await editor())
    await userEvent.type(await editor(), 'unfinished')
    await userEvent.type(canvas.getByRole('textbox', { name: 'メモ' }), 'operator memo')
    await userEvent.click(canvas.getByRole('button', { name: '変更履歴' }))
    await userEvent.click(canvas.getByRole('button', { name: 'エージェント' }))
    await userEvent.click(await canvas.findByRole('link', { name: 'writer' }))
    await expect(await name()).toHaveValue('writer')
    await userEvent.click(await canvas.findByRole('button', { name: 'JSON で編集' }))
    await expect(await editor()).not.toHaveValue('unfinished')
    await expect(canvas.getByRole('textbox', { name: 'メモ' })).toHaveValue('')
    await userEvent.click(canvas.getByRole('button', { name: 'エージェントの一覧へ戻る' }))
    await userEvent.click(await canvas.findByRole('link', { name: 'Kodama' }))
    await expect(await name()).toHaveValue('Unfinished rename')
    await expect(await editor()).toHaveValue('unfinished')
    await expect(canvas.getByRole('textbox', { name: 'メモ' })).toHaveValue('operator memo')
  }}
>
  {@render screen()}
</Story>

<Story
  name="Refresh cached agent detail from the list"
  tags={['!dev']}
  asChild
  beforeEach={pendingWorkspaceSave}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas }) => {
    await canvas.findByText('バージョン 3 で動作中')
    await leaveSettings(canvas.getByRole('dialog'))
    workspaceSaves++
    await userEvent.click(await canvas.findByRole('button', { name: '設定を開く' }))
    await userEvent.click(canvas.getByRole('button', { name: 'エージェント' }))
    await userEvent.click(await canvas.findByRole('link', { name: 'Kodama' }))
    await canvas.findByDisplayValue(/Updated prompt/)
    await expect(canvas.getByDisplayValue(/Updated prompt/)).toHaveAccessibleName(
      'エージェントへの指示',
    )
    await expect(canvas.getByRole('row', { name: /^4 .*Workspace save/ })).toBeVisible()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Observed registry refreshes list and lifecycle actions"
  tags={['!dev']}
  asChild
  beforeEach={observedRegistry}
  parameters={at({ section: 'agents' })}
  play={async ({ canvas }) => {
    const research = within(await canvas.findByRole('row', { name: /^research / }))
    await waitFor(() => expect(research.getByText('設定の適用待ち')).toBeVisible())
    pollChange(ids.research, { appliedVersion: 2, pending: false })
    await waitFor(() => expect(research.queryByText('設定の適用待ち')).toBeNull())
    await userEvent.click(canvas.getByRole('link', { name: 'Kodama' }))
    const name = await canvas.findByRole('textbox', { name: '名前' })
    await userEvent.clear(name)
    await userEvent.type(name, 'Rename draft')
    await userEvent.click(await canvas.findByRole('button', { name: 'JSON で編集' }))
    const editor = canvas.getByRole('textbox', { name: '設定（JSON）' })
    await userEvent.clear(editor)
    await userEvent.type(editor, 'Config draft')
    const memo = canvas.getByRole('textbox', { name: 'メモ' })
    await userEvent.type(memo, 'Memo draft')
    pollDetailRead.mockClear()
    pollChange(ids.kodama, { status: 'paused', updatedAt: Date.now() })
    await canvas.findByRole('button', { name: '再開' })
    await expect(canvas.queryByRole('button', { name: '一時停止' })).not.toBeInTheDocument()
    await expect(pollDetailRead).toHaveBeenCalledOnce()
    await expect(name).toHaveValue('Rename draft')
    await expect(editor).toHaveValue('Config draft')
    await expect(memo).toHaveValue('Memo draft')
    pollChange(ids.writer, { status: 'active' })
    await tick()
    await expect(pollDetailRead).toHaveBeenCalledOnce()
    pollListRead.mockClear()
    polled = polled?.map((row) => ({ ...row }))
    await tick()
    await expect(pollListRead).not.toHaveBeenCalled()
    await expect(pollDetailRead).toHaveBeenCalledOnce()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Observed versions refresh a dirty detail"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    polled = agentRows
    const reset = versionAfterSave(() => observedKodama()?.desiredVersion === 4, observedKodama)
    return () => {
      polled = undefined
      reset()
    }
  }}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'JSON で編集' }))
    const editor = await canvas.findByRole('textbox', { name: '設定（JSON）' })
    const memo = canvas.getByRole('textbox', { name: 'メモ' })
    await userEvent.clear(editor)
    await userEvent.type(editor, 'unsaved')
    await userEvent.type(memo, 'operator memo')
    const desired = holdNextRead()
    try {
      pollChange(ids.kodama, { desiredVersion: 4, appliedVersion: 3 })
      await waitFor(() => expect(desired.waiting).toHaveBeenCalledOnce())
      pollChange(ids.kodama, { desiredVersion: 4, appliedVersion: 4 })
      await tick()
    } finally {
      desired.release()
    }
    await canvas.findByText('バージョン 4 で動作中')
    await canvas.findByText('設定がバージョン 4 に更新されています')
    await canvas.findByRole('row', { name: /^4 .*Workspace save/ })
    await expect(editor).toHaveValue('unsaved')
    await expect(memo).toHaveValue('operator memo')
  }}
>
  {@render screen()}
</Story>

<Story
  name="Leave and restore agent detail"
  tags={['!dev']}
  asChild
  beforeEach={pendingWorkspaceSave}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas, canvasElement }) => {
    const detail = new URL(page.url.href)
    await userEvent.click(await canvas.findByRole('button', { name: 'JSON で編集' }))
    const editor = await canvas.findByRole('textbox', { name: '設定（JSON）' })
    await userEvent.clear(editor)
    await userEvent.type(editor, 'unsaved')
    await userEvent.click(canvas.getByRole('button', { name: 'アーカイブ' }))
    await canvas.findByRole('alertdialog')

    const outer = canvas.getByRole('dialog', { hidden: true })
    const closed = new Promise((resolve) => on(outer, 'close', resolve, { once: true }))
    page.url = new URL('/', detail)
    await closed
    await waitFor(() => expect(canvasElement.querySelector('dialog:modal')).toBeNull())
    const workspace = await canvas.findByRole('button', { name: '設定を開く' })
    workspace.focus()
    await expect(workspace).toHaveFocus()
    const forward = holdNextRead()
    page.url = detail
    await waitFor(() => expect(forward.waiting).toHaveBeenCalledOnce())
    const committed = holdNextRead()
    workspaceSaves++
    await tick()
    try {
      await expect(committed.waiting).not.toHaveBeenCalled()
      forward.release()
      await waitFor(() => expect(committed.waiting).toHaveBeenCalledOnce())
    } finally {
      forward.release()
      committed.release()
    }
    await canvas.findByText(/設定がバージョン .* に更新されています/)
    await expect(await canvas.findByRole('textbox', { name: '設定（JSON）' })).toHaveValue(
      'unsaved',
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
  name="Registry deletion hides stale configuration"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    const query = adminAgents()
    let visible = $state.raw(agentRows)
    adminAgents.mockReturnValue({
      ...query,
      get current() {
        return visible
      },
      refresh: async () => {
        visible = scenario.agents
      },
    })
    return () => adminAgents.mockReset()
  }}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas }) => {
    await canvas.findByLabelText('エージェントへの指示')
    for (const status of ['deleting', 'deleted'] as const) {
      const url = await leaveSettings(canvas.getByRole('dialog'))
      scenario.agents = agentRows.map((row) =>
        row.agentId === ids.kodama ? { ...row, status, updatedAt: row.updatedAt + 1 } : row,
      )
      page.url = url
      await canvas.findByText(status === 'deleting' ? '削除予定です' : '削除済み')
      await expect(canvas.queryByLabelText('名前')).toBeNull()
      await expect(canvas.queryByLabelText('エージェントへの指示')).toBeNull()
      await expect(canvas.queryByLabelText('設定（JSON）')).toBeNull()
      await expect(canvas.queryByRole('button', { name: 'この内容に戻す' })).toBeNull()
    }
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
  name="Provider detail"
  asChild
  beforeEach={data()}
  parameters={{
    ...at({ section: 'credentials', provider: 'openai' }),
    docs: {
      description: {
        story:
          'Per-provider settings screen opened from the credentials list, showing brand icon, status, API key registration, and OAuth/subscription login.',
      },
    },
  }}
>
  {@render screen()}
</Story>

<Story
  name="Login without API keys"
  asChild
  beforeEach={() => {
    useSettings()
    const catalog = providerCatalog()
    providerCatalog.mockReturnValue({
      ...catalog,
      current: {
        ...catalog.current,
        providers: catalog.current.providers.map((entry) => ({ ...entry, apiKey: false })),
      },
    })
    return () => providerCatalog.mockReset()
  }}
  parameters={at({ section: 'credentials', provider: 'openai' })}
  play={async ({ canvas }) => {
    await expect(await canvas.findByText('ChatGPT でログイン')).toBeVisible()
    await expect(canvas.queryByLabelText('キー')).toBeNull()
    await expect(canvas.queryByText('API キー')).toBeNull()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Credential list catches up after overlapping changes"
  tags={['!dev']}
  asChild
  beforeEach={changingCredentials}
  parameters={at({ section: 'credentials' })}
  play={async ({ canvas }) => {
    const list = within(await canvas.findByRole('region', { name: '登録済みの認証情報' }))
    const revoked = await list.findByRole('row', { name: /Anthropic/ })
    await userEvent.click(within(revoked).getByRole('button', { name: '失効' }))
    const confirm = within(await canvas.findByRole('alertdialog')).getByRole('button', {
      name: '失効',
    })
    await waitFor(() => expect(confirm).toBeEnabled())
    const old = holdNextRead()
    try {
      await userEvent.click(confirm)
      await waitFor(() => expect(old.waiting).toHaveBeenCalledOnce())
      await waitFor(() => expect(canvas.queryByRole('alertdialog')).toBeNull())
      await userEvent.click(canvas.getByText('カタログにない提供元'))
      const provider = await canvas.findByRole('textbox', { name: '提供元' })
      await userEvent.clear(provider)
      await userEvent.type(provider, 'another')
      await userEvent.type(canvas.getByLabelText('キー'), 'storybook-only')
      await userEvent.click(canvas.getByRole('button', { name: '登録' }))
      await waitFor(() => expect(credentialChanged).toHaveBeenCalledTimes(2))
      await expect(registerCredential.mock.lastCall?.[0].expectedCredentialId).toBeNull()
    } finally {
      old.release()
    }
    await expect(await list.findByRole('row', { name: /another/ })).toBeVisible()
    await expect(list.queryByRole('row', { name: /Anthropic/ })).toBeNull()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Approve the credential reviewed before a concurrent replacement"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    const reset = replacedCredential()
    registerCredential.mockClear()
    return () => {
      registerCredential.mockReset()
      reset()
    }
  }}
  parameters={at({ section: 'credentials', provider: 'openai' })}
  play={async ({ canvas }) => {
    const key = await canvas.findByLabelText('キー')
    await userEvent.type(key, 'storybook-only')
    const trigger = canvas.getByRole('button', { name: 'API キーで置き換える' })
    await userEvent.click(trigger)
    const review = within(await canvas.findByRole('alertdialog', { name: /OpenAI/ }))
    await expect(review.getByText(/サブスクリプションを失効させます/)).toBeVisible()
    await expect(review.queryByText(/storybook-only/)).toBeNull()
    await expect(registerCredential).not.toHaveBeenCalled()
    await userEvent.click(review.getByRole('button', { name: 'キャンセル' }))
    await expect(key).toHaveValue('storybook-only')
    await expect(registerCredential).not.toHaveBeenCalled()
    await userEvent.click(trigger)
    const original = await canvas.findByRole('alertdialog', { name: /OpenAI/ })
    const changed = '019abf00-0000-7000-8000-0000000000ca'
    scenario.credentials = credentialRows.map((row) =>
      row.credentialId === credentialIds.openai
        ? { ...row, credentialId: changed, kind: 'api_key' }
        : row,
    )
    await credentials().refresh()
    await expect(original).toHaveTextContent('サブスクリプションを失効させます')
    registerCredential.mockRejectedValueOnce(new Error('credential_changed'))
    await userEvent.click(within(original).getByRole('button', { name: '置き換える' }))
    await canvas.findByText('認証情報が変わったため登録しませんでした')
    await expect(registerCredential.mock.lastCall?.[0].expectedCredentialId).toBe(
      credentialIds.openai,
    )
    await expect(key).toHaveValue('storybook-only')
    await userEvent.click(trigger)
    const fresh = await canvas.findByRole('alertdialog', { name: /OpenAI/ })
    await expect(fresh).toHaveTextContent('API キーを失効させます')
    await userEvent.click(within(fresh).getByRole('button', { name: '置き換える' }))
    await canvas.findByText('認証情報を登録しました')
    await expect(registerCredential.mock.lastCall?.[0].expectedCredentialId).toBe(changed)
  }}
>
  {@render screen()}
</Story>

<Story
  name="Registration commits after closing settings"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    credentialChanged.mockClear()
  }}
  parameters={at({ section: 'credentials', provider: 'openai' })}
  play={async ({ canvas }) => {
    const commit = pendingRegistration()
    await userEvent.type(await canvas.findByLabelText('キー'), 'storybook-only')
    await approveReplacement(canvas, 'API キーで置き換える')
    page.url = new URL('/', page.url.href)
    await canvas.findByRole('button', { name: '設定を開く' })
    await expect(credentialChanged).not.toHaveBeenCalled()
    commit()
    await waitFor(() => expect(credentialChanged).toHaveBeenCalledOnce())
  }}
>
  {@render screen()}
</Story>

<Story
  name="Retry an uncertain registration after leaving the form"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    registerCredential.mockClear()
    credentialChanged.mockClear()
    return () => registerCredential.mockReset()
  }}
  parameters={at({ section: 'credentials', provider: 'openai' })}
  play={async ({ canvas }) => {
    const pending = Promise.withResolvers<never>()
    registerCredential.mockReturnValueOnce(pending.promise)
    const key = () => canvas.findByLabelText('キー')
    await userEvent.type(await key(), 'storybook-only')
    await approveReplacement(canvas, 'API キーで置き換える')
    await waitFor(() => expect(registerCredential).toHaveBeenCalledOnce())
    await userEvent.click(canvas.getByRole('button', { name: '変更履歴' }))
    pending.reject(new Error('Registration response lost'))
    await waitFor(() => expect(credentialChanged).toHaveBeenCalledOnce())
    await userEvent.click(canvas.getByRole('button', { name: '認証情報' }))
    await userEvent.click(
      within(await canvas.findByRole('article', { name: 'OpenAI' })).getByRole('button', {
        name: 'OpenAI の設定',
      }),
    )
    await expect(await key()).toHaveValue('')
    const revoked = credentialRows.find((row) => row.status === 'revoked')
    if (!revoked) throw new Error('Missing revoked receipt')
    registerCredential.mockResolvedValueOnce(revoked)
    await userEvent.type(await key(), 'storybook-only')
    await approveReplacement(canvas, 'API キーで置き換える')
    await waitFor(() => expect(credentialChanged).toHaveBeenCalledTimes(2))
    await canvas.findByText('以前に登録しましたが、すでに置き換えられたか失効しています')
    await expect(canvas.queryByText('認証情報を登録しました')).toBeNull()
    const [first, retry] = registerCredential.mock.calls
    await expect(first?.[0].requestId).toBeTruthy()
    await expect(retry?.[0].requestId).toBe(first?.[0].requestId)
    await expect(await key()).toHaveValue('')
  }}
>
  {@render screen()}
</Story>

<Story
  name="Closing settings forgets credential inputs"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    registerCredential.mockClear()
    return () => registerCredential.mockReset()
  }}
  parameters={at({ section: 'credentials', provider: 'openai' })}
  play={async ({ canvas, canvasElement }) => {
    const credentialsUrl = new URL(page.url.href)
    const key = () => canvas.findByLabelText('キー')
    const callback = () => canvas.findByRole('textbox', { name: /リダイレクト/ })
    registerCredential.mockRejectedValueOnce(new Error('Lost registration receipt'))
    await userEvent.type(await key(), 'storybook-only')
    await approveReplacement(canvas, 'API キーで置き換える')
    await canvas.findByText('認証情報を登録できたか分かりません')
    await userEvent.click(canvas.getByRole('button', { name: 'ログイン' }))
    await userEvent.type(await callback(), 'http://127.0.0.1:1455/auth/callback?code=storybook')
    await expect(canvas.getByRole('button', { name: 'ログインして置き換える' })).toBeEnabled()
    // Back and Forward change the URL without calling the dialog's close handler.
    page.url = new URL('/', credentialsUrl)
    await waitFor(() => expect(canvasElement.querySelector('input[name="secret"]')).toBeNull())
    await expect(canvasElement.querySelector('input[name="callbackUrl"]')).toBeNull()
    page.url = credentialsUrl
    await expect(await callback()).toHaveValue('')
    await expect(await key()).toHaveValue('')
    await expect(canvas.getByRole('button', { name: 'ログインして置き換える' })).toBeDisabled()
    await expect(canvas.getByRole('button', { name: 'API キーで置き換える' })).toBeDisabled()
    await userEvent.type(await key(), 'storybook-only')
    await approveReplacement(canvas, 'API キーで置き換える')
    await canvas.findByText('認証情報を登録しました')
    const [first, retry] = registerCredential.mock.calls
    await expect(retry).toEqual(first)
  }}
>
  {@render screen()}
</Story>

<Story
  name="Subscription login"
  asChild
  beforeEach={data()}
  parameters={{
    ...at({ section: 'credentials', provider: 'openai' }),
    docs: {
      description: {
        story:
          "Signing in with ChatGPT: open it, then paste the 127.0.0.1:1455 address the browser could not open. The subscription replaces openai's credential.",
      },
    },
  }}
  play={async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'ログイン' }))
    await expect(await canvas.findByRole('link', { name: 'ChatGPT を開く' })).toHaveAttribute(
      'target',
      '_blank',
    )
  }}
>
  {@render screen()}
</Story>

<Story
  name="Device code"
  asChild
  beforeEach={data({ credentials: [] })}
  parameters={at({ section: 'credentials', provider: 'github-copilot' })}
  play={({ canvas }) => showDeviceCode(canvas)}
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
  name="Switch credential review before the previous close arrives"
  tags={['!dev']}
  asChild
  beforeEach={data()}
  parameters={at({ section: 'credentials' })}
  play={async ({ canvas }) => {
    revokeReviewedCredential.mockClear()
    const trigger = async (provider: RegExp) =>
      within(await canvas.findByRole('row', { name: provider })).getByRole('button', {
        name: '失効',
      })
    const next = await trigger(/OpenAI/)
    await userEvent.click(await trigger(/Anthropic/))
    const first = await canvas.findByRole('alertdialog', { name: /Anthropic/ })
    const closed = new Promise((resolve) => on(first, 'close', resolve, { once: true }))
    // Dispatch both commands in the same task, before the native close event can run.
    within(first).getByRole('button', { name: 'キャンセル' }).click()
    next.click()
    await closed
    const second = await canvas.findByRole('alertdialog', { name: /OpenAI/ })
    const confirm = within(second).getByRole('button', { name: '失効' })
    await waitFor(() => expect(confirm).toBeEnabled())
    await expect(revokeReviewedCredential).not.toHaveBeenCalled()
    await userEvent.click(confirm)
    await expect(revokeReviewedCredential).toHaveBeenCalledOnce()
    await expect(revokeReviewedCredential).toHaveBeenCalledWith({
      credentialId: credentialIds.openai,
      reviewedAgents: [ids.kodama, ids.research, ids.writer],
    })
    // The command's completion refreshes the shared credential list. Leaving it in flight lets
    // that refresh land in a later story, after that story has pointed the list at a replacement,
    // and the row disappears before its already-revoked toast can be shown.
    await canvas.findByText('失効させました')
  }}
>
  {@render screen()}
</Story>

<Story
  name="Refresh a pinned credential list on entry from audit"
  tags={['!dev']}
  asChild
  beforeEach={replacedCredential}
  parameters={at({ section: 'audit' })}
  play={async ({ canvas }) => {
    const table = within(await canvas.findByRole('table'))
    await table.findByText('認証情報を登録')
    const template = credentialRows[1]
    if (!template) throw new Error('Missing credential')
    scenario.credentials = [
      ...credentialRows,
      { ...template, provider: 'another', credentialId: crypto.randomUUID() },
    ]
    await userEvent.click(canvas.getByRole('button', { name: '認証情報' }))
    await waitFor(() => expect(canvas.getByRole('row', { name: /another/ })).toBeVisible())
  }}
>
  {@render screen()}
</Story>

<Story
  name="Review a replacement before revoking"
  tags={['!dev']}
  asChild
  beforeEach={replacedCredential}
  parameters={at({ section: 'credentials' })}
  play={async ({ canvas }) => {
    const list = within(await canvas.findByRole('region', { name: '登録済みの認証情報' }))
    const row = await list.findByRole('row', { name: /Anthropic/ })
    const old = credentialRows.find((credential) => credential.provider === 'anthropic')
    if (!old) throw new Error('Missing credential')
    const replacement = { ...old, credentialId: crypto.randomUUID(), createdAt: Date.now() }
    scenario.credentials = [replacement, { ...old, status: 'revoked' }]
    await userEvent.click(within(row).getByRole('button', { name: '失効' }))
    await waitFor(() => expect(row).not.toBeInTheDocument())
    await expect(canvas.queryByRole('alertdialog')).toBeNull()
    await waitFor(
      () => expect(canvas.getByText('この認証情報はすでに失効しています')).toBeVisible(),
      { timeout: 5_000 },
    )
    await expect(revokeReviewedCredential).not.toHaveBeenCalled()
    const fresh = await list.findByRole('row', { name: /Anthropic/ })
    await userEvent.click(within(fresh).getByRole('button', { name: '失効' }))
    const confirm = within(await canvas.findByRole('alertdialog')).getByRole('button', {
      name: '失効',
    })
    await waitFor(() => expect(confirm).toBeEnabled())
    await userEvent.click(confirm)
    await expect(revokeReviewedCredential).toHaveBeenCalledOnce()
    await expect(revokeReviewedCredential).toHaveBeenCalledWith({
      credentialId: replacement.credentialId,
      reviewedAgents: [],
    })
    await canvas.findByText('失効させました')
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

<Story
  name="Usage"
  asChild
  beforeEach={data()}
  parameters={at({ section: 'usage' })}
  play={async ({ canvas }) => {
    const total = within(await canvas.findByRole('region', { name: '期間の合計' }))
    await expect(total.getByText('$0.96')).toBeVisible()
    await expect(total.getByText('322,400')).toBeVisible()
    await expect(total.getByText('81（失敗 2）')).toBeVisible()
    await expect(canvas.getByRole('columnheader', { name: '失敗' })).toBeInTheDocument()
    await expect(canvas.queryByRole('columnheader', { name: '量が不明' })).toBeNull()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Usage on a single day"
  asChild
  beforeEach={data()}
  parameters={at({ section: 'usage' })}
  play={async ({ canvas }) => {
    const start = await canvas.findByLabelText('開始日（UTC）')
    const end = canvas.getByLabelText('終了日（UTC）')
    await fireEvent.input(start, { target: { value: '' } })
    await canvas.findByText('期間が正しくありません')
    usage.mockClear()
    await fireEvent.input(end, { target: { value: '2024-02-29' } })
    await fireEvent.input(start, { target: { value: '2024-03-01' } })
    await expect(canvas.getByText('期間が正しくありません')).toBeVisible()
    await expect(usage).not.toHaveBeenCalled()
    await fireEvent.input(start, { target: { value: '2024-02-29' } })
    await waitFor(() =>
      expect(usage).toHaveBeenCalledWith({
        from: '2024-02-29',
        to: '2024-03-01',
        groupBy: 'day',
      }),
    )
    await expect(canvas.queryByText('期間が正しくありません')).toBeNull()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Restore paged usage after ingestion"
  tags={['!dev']}
  asChild
  beforeEach={pagedUsage}
  parameters={at({ section: 'usage' })}
  play={async ({ canvas }) => {
    await fireEvent.input(await canvas.findByLabelText('開始日（UTC）'), {
      target: { value: '2026-11-01' },
    })
    await fireEvent.input(canvas.getByLabelText('終了日（UTC）'), {
      target: { value: '2026-11-30' },
    })
    await userEvent.selectOptions(canvas.getByRole('combobox'), 'model')
    const more = () => canvas.getByRole('button', { name: 'さらに読み込む' })
    await userEvent.click(more())
    await expect(await canvas.findByRole('row', { name: /model\/boundary/ })).toHaveTextContent(
      '10',
    )
    const url = await leaveSettings(canvas.getByRole('dialog'))
    scenario.usageIncomplete = false
    const forward = holdNextRead()
    page.url = url
    try {
      await waitFor(() => expect(forward.waiting).toHaveBeenCalledOnce())
      await expect(more()).toBeDisabled()
      await expect(canvas.queryByText('2026-11-01/model/boundary')).toBeNull()
    } finally {
      forward.release()
    }
    await canvas.findByText('2026-11-01/model/current')
    await expect(canvas.getByLabelText('終了日（UTC）')).toHaveValue('2026-11-30')
    await expect(canvas.queryByText('集計が完了していません')).toBeNull()
    const continuation = holdNextRead()
    try {
      await userEvent.click(more())
      await waitFor(() => expect(continuation.waiting).toHaveBeenCalledOnce())
      await expect(canvas.queryByText('2026-11-01/model/boundary')).toBeNull()
      await expect(more()).toBeDisabled()
    } finally {
      continuation.release()
    }
    const refreshed = await canvas.findByRole('row', { name: /model\/boundary/ })
    await expect(within(refreshed).getByRole('cell', { name: '20' })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'さらに読み込む' })).toBeNull()
    await expect(canvas.getAllByRole('row')).toHaveLength(3)
    await leaveSettings(canvas.getByRole('dialog'))
  }}
>
  {@render screen()}
</Story>

<Story
  name="Ignore a late usage page after a filter change"
  tags={['!dev']}
  asChild
  beforeEach={pagedUsage}
  parameters={at({ section: 'usage' })}
  play={async ({ canvas }) => {
    const more = await canvas.findByRole('button', { name: 'さらに読み込む' })
    await waitFor(() => expect(more).toBeEnabled())
    const old = holdNextRead()
    try {
      await userEvent.click(more)
      await waitFor(() => expect(old.waiting).toHaveBeenCalledOnce())
      await userEvent.selectOptions(canvas.getByRole('combobox'), 'model')
      await userEvent.click(canvas.getByRole('button', { name: 'さらに読み込む' }))
      await canvas.findByRole('row', { name: /model\/boundary/ })
    } finally {
      old.release()
    }
    await userEvent.click(canvas.getByRole('button', { name: 'さらに読み込む' }))
    await canvas.findByRole('row', { name: /model\/old tail/ })
    await expect(canvas.getAllByRole('row')).toHaveLength(4)
    await expect(canvas.queryByRole('row', { name: /day\/boundary/ })).toBeNull()
    await leaveSettings(canvas.getByRole('dialog'))
  }}
>
  {@render screen()}
</Story>

<Story
  name="Overlapping reads of the same usage cursor across reopen"
  tags={['!dev']}
  asChild
  beforeEach={pagedUsage}
  parameters={at({ section: 'usage' })}
  play={async ({ canvas }) => {
    const more = () => canvas.getByRole('button', { name: 'さらに読み込む' })
    await waitFor(() => expect(more()).toBeEnabled())
    const old = holdNextRead()
    try {
      await userEvent.click(more())
      await waitFor(() => expect(old.waiting).toHaveBeenCalledOnce())
      const url = await leaveSettings(canvas.getByRole('dialog'))
      scenario.usageIncomplete = false
      page.url = url
      await canvas.findByRole('row', { name: /day\/current/ })
      await waitFor(() => expect(more()).toBeEnabled())
      const fresh = holdNextRead()
      try {
        await userEvent.click(more())
        await waitFor(() => expect(fresh.waiting).toHaveBeenCalledOnce())
        old.release()
        // Flush the old response and all of its continuations while the new response is held.
        await new Promise((resolve) => setTimeout(resolve, 0))
        await expect(canvas.queryByRole('row', { name: /day\/boundary/ })).toBeNull()
        await expect(more()).toBeDisabled()
      } finally {
        fresh.release()
      }
      const row = await canvas.findByRole('row', { name: /day\/boundary/ })
      await waitFor(() => expect(within(row).getByRole('cell', { name: '20' })).toBeVisible())
      await expect(canvas.queryByRole('button', { name: 'さらに読み込む' })).toBeNull()
    } finally {
      old.release()
    }
  }}
>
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

<Story
  name="Agent list search and create dialog"
  tags={['!dev']}
  asChild
  beforeEach={data()}
  parameters={at({ section: 'agents' })}
  play={async ({ canvas }) => {
    await canvas.findByText('Kodama')
    const search = canvas.getByLabelText('エージェント一覧を検索')
    await userEvent.type(search, 'research')
    await waitFor(() => expect(canvas.queryByText('Kodama')).toBeNull())
    await userEvent.click(canvas.getByRole('link', { name: /^research$/ }))
    await userEvent.click(await canvas.findByRole('button', { name: 'エージェントの一覧へ戻る' }))
    const result = await canvas.findByRole('link', { name: /^research$/ })
    await expect(result).toHaveFocus()
    await expect(canvas.getByLabelText('エージェント一覧を検索')).toHaveValue('research')
    await expect(canvas.queryByText('Kodama')).toBeNull()
    await userEvent.click(canvas.getByRole('button', { name: 'エージェント検索をクリア' }))
    await canvas.findByText('Kodama')
    await userEvent.click(canvas.getByRole('button', { name: '新しいエージェント' }))
    await userEvent.click(
      await canvas.findByText('名前を付けて作成', { selector: '[data-slot="dropdown-menu-item"]' }),
    )
    const dialog = await canvas.findByRole('dialog', { name: '新しいエージェントを作成' })
    await expect(within(dialog).getByRole('button', { name: '作成' })).toBeDisabled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
    await waitFor(() =>
      expect(canvas.queryByRole('dialog', { name: '新しいエージェントを作成' })).toBeNull(),
    )
  }}
>
  {@render screen()}
</Story>

<Story name="Audit" asChild beforeEach={data()} parameters={at({ section: 'audit' })}>
  {@render screen()}
</Story>

<Story
  name="Audit filters narrow rows"
  tags={['!dev']}
  asChild
  beforeEach={data()}
  parameters={at({ section: 'audit' })}
  play={async ({ canvas }) => {
    const table = () => within(canvas.getByRole('table'))
    await within(await canvas.findByRole('table')).findByText('設定を更新')
    await userEvent.selectOptions(canvas.getByLabelText('操作'), 'credential.put')
    await waitFor(() => expect(table().queryByText('設定を更新')).toBeNull())
    await table().findByText('認証情報を登録')
    await userEvent.selectOptions(canvas.getByLabelText('対象'), ids.kodama)
    await waitFor(() => expect(canvas.getByText('条件に一致する変更はありません。')).toBeVisible())
    await userEvent.click(canvas.getByRole('button', { name: '絞り込みを解除' }))
    await within(await canvas.findByRole('table')).findByText('設定を更新')
    await expect(canvas.getByLabelText('操作')).toHaveValue('')
    await expect(canvas.getByLabelText('対象')).toHaveValue('')
  }}
>
  {@render screen()}
</Story>

<Story
  name="Audit period restarts when settings reopen"
  tags={['!dev']}
  asChild
  beforeEach={data()}
  parameters={at({ section: 'audit' })}
  play={async ({ canvas }) => {
    const lastStart = () => Math.max(0, ...audit.mock.calls.map(([query]) => query.from ?? 0))
    await userEvent.selectOptions(await canvas.findByLabelText('期間'), '24h')
    await waitFor(() => expect(lastStart()).toBeGreaterThan(0))
    const url = await leaveSettings(canvas.getByRole('dialog'))
    const before = lastStart()
    page.url = url
    await waitFor(() => expect(lastStart()).toBeGreaterThan(before))
  }}
>
  {@render screen()}
</Story>

<Story
  name="Restore paged audit after a workspace save"
  tags={['!dev']}
  asChild
  beforeEach={pagedAudit}
  parameters={at({ section: 'audit' })}
  play={async ({ canvas }) => {
    const auditUrl = new URL(page.url.href)
    const more = () => canvas.findByRole('button', { name: 'さらに読み込む' })
    await userEvent.click(await more())
    await within(await canvas.findByRole('table')).findByText('認証情報を登録')
    const dialog = canvas.getByRole('dialog')
    const closed = new Promise((resolve) => on(dialog, 'close', resolve, { once: true }))
    page.url = new URL('/', auditUrl)
    await closed
    await canvas.findByRole('button', { name: '設定を開く' })
    const forward = holdNextRead()
    page.url = auditUrl
    await waitFor(() => expect(forward.waiting).toHaveBeenCalledOnce())
    const committed = holdNextRead()
    workspaceSaves++
    await tick()
    try {
      await expect(committed.waiting).not.toHaveBeenCalled()
      await expect(await more()).toBeDisabled()
      forward.release()
      await waitFor(() => expect(committed.waiting).toHaveBeenCalledOnce())
      await expect(await more()).toBeDisabled()
    } finally {
      forward.release()
      committed.release()
    }
    const table = within(await canvas.findByRole('table'))
    await table.findByText('設定を更新')
    await expect(table.queryByText('認証情報を登録')).toBeNull()
    await expect(table.queryByText('一時停止')).toBeNull()
    await userEvent.click(await more())
    await table.findByText('一時停止')
    await table.findByText('認証情報を登録')
    await expect(canvas.getAllByRole('row')).toHaveLength(5)
  }}
>
  {@render screen()}
</Story>

<Story
  name="Registration commits after navigating to Audit"
  tags={['!dev']}
  asChild
  beforeEach={pagedAudit}
  parameters={at({ section: 'credentials', provider: 'openai' })}
  play={async ({ canvas }) => {
    const commit = pendingRegistration()
    await userEvent.type(await canvas.findByLabelText('キー'), 'storybook-only')
    await approveReplacement(canvas, 'API キーで置き換える')
    await userEvent.click(canvas.getByRole('button', { name: '変更履歴' }))
    await userEvent.click(await canvas.findByRole('button', { name: 'さらに読み込む' }))
    const table = within(await canvas.findByRole('table'))
    await expect(await table.findByText('認証情報を登録')).toBeVisible()
    await expect(canvas.getAllByRole('row')).toHaveLength(4)
    commit()
    await waitFor(() => expect(canvas.getAllByRole('row')).toHaveLength(3))
    await expect(canvas.getAllByRole('row')[1]).toHaveTextContent('認証情報を登録')
    await expect(table.queryByText('一時停止')).toBeNull()
    await expect(credentialChanged).toHaveBeenCalledOnce()
  }}
>
  {@render screen()}
</Story>

<Story name="Consistency" asChild beforeEach={data()} parameters={at({ section: 'consistency' })}>
  {@render screen()}
</Story>

<Story
  name="Consistency with unknown owners"
  asChild
  beforeEach={data({
    failing: ['adminAgents'],
    consistency: {
      ...consistencyReport,
      counts: { ...consistencyReport.counts, orphan_memory: 1 },
      findings: [
        ...consistencyReport.findings,
        {
          agentId: 'missing-owner',
          check: 'orphan_memory',
          detail: 'unregistered',
          facts: { agentStatus: 'unregistered' },
          action: 'reported',
        },
      ],
    },
  })}
  parameters={at({ section: 'consistency' })}
  play={async ({ canvas }) => {
    const drift = await canvas.findByRole('row', { name: /再適用済み/ })
    await waitFor(() => expect(within(drift).getByText('名前を取得できません')).toBeVisible())
    const orphan = canvas.getByRole('row', { name: /所有者のいない記憶/ })
    await expect(within(orphan).getByText('未登録のエージェント')).toBeVisible()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Consistency check failed"
  asChild
  beforeEach={data({
    consistency: { ...cleanReport, complete: false, failed: ['orphan_memory'] },
  })}
  parameters={at({ section: 'consistency' })}
>
  {@render screen()}
</Story>

<Story
  name="Consistency clean"
  asChild
  beforeEach={data({ consistency: cleanReport })}
  parameters={at({ section: 'consistency' })}
>
  {@render screen()}
</Story>

<Story
  name="Distinguish a failed check from a clean result"
  tags={['!dev']}
  asChild
  beforeEach={changingReport}
  parameters={at({ section: 'consistency' })}
  play={async ({ canvas }) => {
    const url = await leaveSettings(await canvas.findByRole('dialog'))
    scenario.consistency = { ...cleanReport, complete: false, failed: ['orphan_memory'] }
    page.url = url
    await canvas.findByText('確認できなかった項目があります')
    await expect(canvas.getByText(/所有者のいない記憶を確認できませんでした/)).toBeVisible()
    await expect(canvas.queryByText('所有者のいない記憶 0')).toBeNull()
    await expect(canvas.queryByText('未適用の設定 0')).toBeNull()
    await expect(canvas.queryByText('不整合は見つかりませんでした。')).toBeNull()
    await leaveSettings(canvas.getByRole('dialog'))
    scenario.consistency = cleanReport
    page.url = url
    await waitFor(() => expect(canvas.getByText('不整合は見つかりませんでした。')).toBeVisible())
    await expect(canvas.queryByText(/所有者のいない記憶/)).toBeNull()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Restore report after an external consistency check"
  tags={['!dev']}
  asChild
  beforeEach={changingReport}
  parameters={at({ section: 'consistency' })}
  play={async ({ canvas }) => {
    await canvas.findByText('まだチェックしていません')
    const url = await leaveSettings(canvas.getByRole('dialog'))
    scenario.consistency = consistencyReport
    page.url = url
    await canvas.findByText('再適用済み')
    await expect(runConsistency).not.toHaveBeenCalled()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Consistency repair refreshes agent versions"
  tags={['!dev']}
  asChild
  beforeEach={() => consistencyRepair(false)}
  parameters={at({ section: 'agents' })}
  play={async ({ canvas }) => {
    await canvas.findByText('設定の適用待ち')
    await userEvent.click(canvas.getByRole('button', { name: '点検' }))
    await userEvent.click(await canvas.findByRole('button', { name: '今すぐチェック' }))
    await waitFor(() => expect(registryChanged).toHaveBeenCalledOnce())
    await userEvent.click(canvas.getByRole('button', { name: 'エージェント' }))
    const row = await canvas.findByRole('row', { name: /research/ })
    await expect(within(row).queryByText('設定の適用待ち')).toBeNull()
    await userEvent.click(within(row).getByRole('link', { name: 'research' }))
    // The detail query still has 1/2 at the identical timestamp and desired version.
    await canvas.findByText('バージョン 2 で動作中')
  }}
>
  {@render screen()}
</Story>

<Story
  name="Lost consistency receipt reconciles the repair"
  tags={['!dev']}
  asChild
  beforeEach={() => consistencyRepair(true)}
  parameters={at({ section: 'consistency' })}
  play={async ({ canvas }) => {
    await canvas.findByText('まだチェックしていません')
    await userEvent.click(canvas.getByRole('button', { name: '今すぐチェック' }))
    await canvas.findByText('チェックが完了したか分かりません')
    await canvas.findByText('再適用済み')
    await expect(registryChanged).toHaveBeenCalledOnce()
    await userEvent.click(canvas.getByRole('button', { name: 'エージェント' }))
    const row = await canvas.findByRole('row', { name: /research/ })
    await expect(within(row).queryByText('設定の適用待ち')).toBeNull()
    await userEvent.click(within(row).getByRole('link', { name: 'research' }))
    await canvas.findByText('バージョン 2 で動作中')
    await expect(runConsistency).toHaveBeenCalledOnce()
  }}
>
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

<Story
  name="Replay an unconfirmed config save"
  tags={['!dev']}
  asChild
  beforeEach={uncertainConfig}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas }) => {
    const pending = Promise.withResolvers<never>()
    writeConfig.mockReturnValueOnce(pending.promise)
    const editor = () => canvas.findByRole('textbox', { name: '設定（JSON）' })
    await userEvent.click(await canvas.findByRole('button', { name: 'JSON で編集' }))
    // Trailing whitespace keeps the JSON valid while making the operator's edit observable.
    const original = await editor()
    if (!(original instanceof HTMLTextAreaElement)) throw new Error('Missing JSON editor')
    const json = `${original.value} `
    await userEvent.type(original, '{End} ')
    await userEvent.type(canvas.getByRole('textbox', { name: 'メモ' }), 'keep memo')
    const save = () => canvas.getByRole('button', { name: '新しいバージョンとして保存' })
    await userEvent.click(save())
    await waitFor(() => expect(writeConfig).toHaveBeenCalledOnce())
    await userEvent.click(canvas.getByRole('button', { name: '変更履歴' }))
    configCommitted = true
    pending.reject(new Error('Acknowledgement lost after storing v4'))
    await waitFor(() => expect(configChanged).toHaveBeenCalledWith(ids.kodama))
    await waitFor(() => expect(agentConfig(ids.kodama).current?.config?.version).toBe(4))
    await canvas.findByText('設定を保存できたか分かりません')
    await userEvent.click(canvas.getByRole('button', { name: 'エージェント' }))
    await userEvent.click(await canvas.findByRole('link', { name: 'Kodama' }))
    await expect(await editor()).toHaveValue(json)
    await expect(canvas.getByRole('textbox', { name: 'メモ' })).toHaveValue('keep memo')
    const memo = canvas.getByRole('textbox', { name: 'メモ' })
    writeConfig.mockRejectedValueOnce(new Error('Version conflict'))
    await userEvent.type(memo, '!')
    await userEvent.click(save())
    await waitFor(() => expect(configChanged).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(save()).toBeEnabled())
    await userEvent.type(memo, '{End}{Backspace}')
    await userEvent.click(save())
    await waitFor(() => expect(configChanged).toHaveBeenCalledTimes(3))
    const [first, conflict, retry] = writeConfig.mock.calls
    await expect(conflict?.[0].requestId).not.toBe(first?.[0].requestId)
    await expect(first?.[0]).toMatchObject({
      agentId: ids.kodama,
      expectedVersion: 3,
      settingsJson: json,
      comment: 'keep memo',
      requestId: expect.any(String),
    })
    await expect(retry).toEqual(first)
  }}
>
  {@render screen()}
</Story>

<Story
  name="Replay an unconfirmed rollback"
  tags={['!dev']}
  asChild
  beforeEach={uncertainConfig}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas }) => {
    const pending = Promise.withResolvers<never>()
    rollbackConfig.mockReturnValueOnce(pending.promise)
    await userEvent.type(await canvas.findByRole('textbox', { name: 'メモ' }), 'unfinished memo')
    const row = canvas.getByRole('row', { name: /^2 / })
    await userEvent.click(within(row).getByRole('button', { name: 'この内容に戻す' }))
    await expect(await canvas.findByRole('alertdialog')).toHaveTextContent('実行時の確認')
    expect(rollbackConfig).not.toHaveBeenCalled()
    await userEvent.click(canvas.getByRole('button', { name: '設定を戻す' }))
    await waitFor(() => expect(rollbackConfig).toHaveBeenCalledOnce())
    await userEvent.click(canvas.getByRole('button', { name: '変更履歴' }))
    configCommitted = true
    pending.reject(new Error('Rollback acknowledgement lost after storing v4'))
    await waitFor(() => expect(configChanged).toHaveBeenCalledWith(ids.kodama))
    await waitFor(() => expect(agentConfig(ids.kodama).current?.config?.version).toBe(4))
    await userEvent.click(canvas.getByRole('button', { name: 'エージェント' }))
    await userEvent.click(await canvas.findByRole('link', { name: 'Kodama' }))
    rollbackConfig.mockResolvedValueOnce({
      version: 4,
      apply: { state: 'failed', appliedVersion: 3 },
    })
    await userEvent.click(await canvas.findByRole('button', { name: 'もう一度実行' }))
    await canvas.findByText('バージョン 4 を保存しましたが、エージェントに反映できませんでした')
    await expect(canvas.getByRole('textbox', { name: 'メモ' })).toHaveValue('unfinished memo')
    const [first, retry] = rollbackConfig.mock.calls
    await expect(first?.[0]).toMatchObject({
      agentId: ids.kodama,
      expectedVersion: 3,
      toVersion: 2,
      requestId: expect.any(String),
    })
    await expect(retry).toEqual(first)
    await waitFor(() => expect(canvas.queryByRole('button', { name: 'もう一度実行' })).toBeNull())
  }}
>
  {@render screen()}
</Story>

<Story
  name="A refused rollback offers no replay"
  tags={['!dev']}
  asChild
  beforeEach={uncertainConfig}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas }) => {
    rollbackConfig.mockRejectedValueOnce(
      refusal('version_conflict: agent is no longer at version 3'),
    )
    const row = await canvas.findByRole('row', { name: /^2 / })
    await userEvent.click(within(row).getByRole('button', { name: 'この内容に戻す' }))
    await expect(await canvas.findByRole('alertdialog')).toHaveTextContent('実行時の確認')
    expect(rollbackConfig).not.toHaveBeenCalled()
    await userEvent.click(canvas.getByRole('button', { name: '設定を戻す' }))
    await canvas.findByText('設定を保存できませんでした')
    await expect(canvas.queryByRole('button', { name: 'もう一度実行' })).toBeNull()
    await expect(
      within(canvas.getByRole('row', { name: /^2 / })).getByRole('button', {
        name: 'この内容に戻す',
      }),
    ).toBeEnabled()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Archive confirmation"
  asChild
  beforeEach={data()}
  parameters={at({ section: 'agents' })}
  play={async ({ canvas }) => {
    const row = await canvas.findByRole('row', { name: /^Kodama / })
    await userEvent.click(within(row).getByRole('button', { name: 'アーカイブ' }))
    await canvas.findByRole('alertdialog')
  }}
>
  {@render screen()}
</Story>

<Story
  name="Pause confirmation"
  asChild
  beforeEach={data()}
  parameters={at({ section: 'agents' })}
  play={async ({ canvas }) => {
    const row = await canvas.findByRole('row', { name: /^Kodama / })
    await userEvent.click(within(row).getByRole('button', { name: '一時停止' }))
    await canvas.findByRole('alertdialog')
  }}
>
  {@render screen()}
</Story>

<Story
  name="Archive discloses withdrawn inputs in list and detail"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    moveAgent.mockClear()
  }}
  parameters={at({ section: 'agents' })}
  play={async ({ canvas }) => {
    const review = async (trigger: HTMLElement) => {
      await userEvent.click(trigger)
      const dialog = await canvas.findByRole('alertdialog', {
        name: 'Kodama をアーカイブしますか？',
      })
      await expect(dialog).toHaveAccessibleDescription(
        /待機中の入力を取り下げます。.*復元しても、取り下げた入力は元に戻りません。/,
      )
      return within(dialog)
    }
    const row = await canvas.findByRole('row', { name: /^Kodama / })
    const list = await review(within(row).getByRole('button', { name: 'アーカイブ' }))
    await userEvent.click(list.getByRole('button', { name: 'キャンセル' }))
    await userEvent.click(within(row).getByRole('link', { name: 'Kodama' }))
    const detail = await review(await canvas.findByRole('button', { name: 'アーカイブ' }))
    await expect(moveAgent).not.toHaveBeenCalled()
    await userEvent.click(detail.getByRole('button', { name: 'アーカイブ' }))
    await waitFor(() =>
      expect(moveAgent.mock.calls).toEqual([[{ agentId: ids.kodama, action: 'archive' }]]),
    )
  }}
>
  {@render screen()}
</Story>

<Story
  name="Confirm pause from list"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    moveAgent.mockClear()
  }}
  parameters={at({ section: 'agents' })}
  play={async ({ canvas }) => {
    const row = await canvas.findByRole('row', { name: /^Kodama / })
    await confirmPause(canvas, within(row).getByRole('button', { name: '一時停止' }))
    await canvas.findByText('Kodama を一時停止しました')
    await userEvent.click(canvas.getByRole('button', { name: '設定を閉じる' }))
    await canvas.findByRole('button', { name: '設定を開く' })
  }}
>
  {@render screen()}
</Story>

<Story
  name="Pause superseded after settings close"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    registryChanged.mockClear()
    moveAgent.mockClear()
    return () => moveAgent.mockReset()
  }}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas }) => {
    const completed = Promise.withResolvers<void>()
    moveAgent.mockImplementationOnce(async () => {
      await completed.promise
      const row = agentRows.find((item) => item.agentId === ids.kodama)
      if (!row) throw new Error('Missing agent')
      return { ...row, status: 'active' }
    })
    await confirmPause(canvas, await canvas.findByRole('button', { name: '一時停止' }))
    page.url = new URL('/', page.url.href)
    await canvas.findByRole('button', { name: '設定を開く' })
    await expect(registryChanged).not.toHaveBeenCalled()
    completed.resolve()
    await waitFor(() => expect(registryChanged).toHaveBeenCalledOnce())
    await canvas.findByText('Kodama の現在の状態：稼働中')
    await expect(canvas.queryByText('Kodama を一時停止しました')).toBeNull()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Subscription finish returns a revoked receipt"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    finishSubscriptionLogin.mockClear()
    return () => finishSubscriptionLogin.mockReset()
  }}
  parameters={at({ section: 'credentials', provider: 'openai' })}
  play={async ({ canvas }) => {
    const template = credentialRows.find((row) => row.kind === 'oauth_subscription')
    if (!template) throw new Error('Missing subscription')
    finishSubscriptionLogin.mockResolvedValueOnce({ ...template, status: 'revoked' })
    await userEvent.click(await canvas.findByRole('button', { name: 'ログイン' }))
    await userEvent.type(
      await canvas.findByRole('textbox', { name: /リダイレクト/ }),
      'http://127.0.0.1:1455/auth/callback?code=storybook',
    )
    await userEvent.click(canvas.getByRole('button', { name: 'ログインして置き換える' }))
    const review = await canvas.findByRole('alertdialog', { name: /OpenAI/ })
    await expect(review).toHaveTextContent('サブスクリプションを失効させます')
    await expect(review).not.toHaveTextContent('code=storybook')
    await expect(finishSubscriptionLogin).not.toHaveBeenCalled()
    await userEvent.click(within(review).getByRole('button', { name: 'キャンセル' }))
    await expect(finishSubscriptionLogin).not.toHaveBeenCalled()
    await approveReplacement(canvas, 'ログインして置き換える')
    await expect(finishSubscriptionLogin.mock.lastCall?.[0].expectedCredentialId).toBe(
      credentialIds.openai,
    )
    await canvas.findByText('以前に登録しましたが、すでに置き換えられたか失効しています')
    await expect(canvas.queryByText('ChatGPT でログインしました')).toBeNull()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Change the avatar"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    setAgentAvatar.mockClear()
  }}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas }) => {
    const save = await canvas.findByRole('button', { name: 'アバターを変更' })
    await expect(save).toBeDisabled()
    await userEvent.click(canvas.getByRole('radio', { name: '博士帽' }))
    await userEvent.click(save)
    await expect(setAgentAvatar).toHaveBeenCalledWith({
      agentId: ids.kodama,
      avatar: { accessory: 'mortarboard' },
    })
    const reset = canvas.getByRole('button', { name: '初期の姿に戻す' })
    await waitFor(() => expect(reset).toBeEnabled())
    await expect(save).toBeDisabled()
    await expect(canvas.getByRole('radio', { name: '博士帽' })).toBeChecked()
    await userEvent.click(reset)
    await expect(setAgentAvatar).toHaveBeenLastCalledWith({ agentId: ids.kodama, avatar: null })
    await waitFor(() => expect(canvas.getByRole('radio', { name: 'なし' })).toBeChecked())
  }}
>
  {@render screen()}
</Story>

<Story
  name="Refused rename keeps dirty fields"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    registryChanged.mockClear()
    renameAgent.mockRejectedValueOnce(refusal('Unknown agent'))
    return () => renameAgent.mockReset()
  }}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas }) => {
    const name = await canvas.findByRole('textbox', { name: '名前' })
    const submit = canvas.getByRole('button', { name: '変更' })
    await userEvent.clear(name)
    await userEvent.type(name, 'New name')
    await userEvent.click(submit)
    await canvas.findByText('名前を変更できませんでした')
    await waitFor(() => expect(name).not.toHaveAttribute('readonly'))
    await expect(name).toHaveValue('New name')
    await expect(submit).toBeEnabled()
    await userEvent.type(name, ' 2')
    await userEvent.click(submit)
    await expect(renameAgent).toHaveBeenLastCalledWith({
      agentId: ids.kodama,
      displayName: 'New name 2',
    })
    await waitFor(() => expect(registryChanged).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(name).not.toHaveAttribute('readonly'))
  }}
>
  {@render screen()}
</Story>

<Story
  name="Whitespace does not preserve an obsolete name"
  tags={['!dev']}
  asChild
  beforeEach={changingNames}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas }) => {
    const name = await canvas.findByRole('textbox', { name: '名前' })
    const submit = canvas.getByRole('button', { name: '変更' })
    await userEvent.type(name, ' ')
    await expect(submit).toBeDisabled()
    scenario.agents = agentRows.map((row) =>
      row.agentId === ids.kodama
        ? { ...row, displayName: 'Notes', updatedAt: row.updatedAt + 1 }
        : row,
    )
    workspaceSaves++
    await waitFor(() => expect(name).toHaveValue('Notes'))
    await userEvent.type(name, ' 2')
    await userEvent.click(submit)
    await waitFor(() =>
      expect(renameAgent.mock.calls).toEqual([[{ agentId: ids.kodama, displayName: 'Notes 2' }]]),
    )
    await waitFor(() => expect(name).not.toHaveAttribute('readonly'))
  }}
>
  {@render screen()}
</Story>

<Story
  name="Reconcile rename acknowledgements"
  tags={['!dev']}
  asChild
  beforeEach={changingNames}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas }) => {
    const lost = Promise.withResolvers<never>()
    renameAgent.mockReturnValueOnce(lost.promise)
    const name = await canvas.findByRole('textbox', { name: '名前' })
    const submit = canvas.getByRole('button', { name: '変更' })
    await userEvent.clear(name)
    await userEvent.type(name, 'Confirmed')
    await userEvent.click(submit)
    await waitFor(() => expect(renameAgent).toHaveBeenCalledOnce())
    lost.reject(new Error('Lost rename receipt'))
    await canvas.findByText('名前を変更できたか分かりません')
    await waitFor(() => expect(registryChanged).toHaveBeenCalledOnce())
    await waitFor(() => expect(name).not.toHaveAttribute('readonly'))
    await expect(name).toHaveValue('Confirmed')
    await expect(submit).toBeDisabled()
    const row = agentRows.find((item) => item.agentId === ids.kodama)
    if (!row) throw new Error('Missing agent')
    renameAgent.mockResolvedValueOnce({
      ...row,
      displayName: 'Older',
      updatedAt: row.updatedAt + 11,
    })
    await userEvent.clear(name)
    await userEvent.type(name, 'Older')
    await userEvent.click(submit)
    await waitFor(() => expect(name).toHaveValue('More recent'))
    await expect(submit).toBeDisabled()
    await expect(renameAgent).toHaveBeenCalledTimes(2)
  }}
>
  {@render screen()}
</Story>

<Story
  name="GitHub Copilot sign-in shows its code at once"
  asChild
  beforeEach={() => {
    useSettings({ credentials: [] })
    finishSubscriptionLogin.mockClear()
    return () => finishSubscriptionLogin.mockReset()
  }}
  parameters={at({ section: 'credentials', provider: 'github-copilot' })}
  play={async ({ canvas }) => {
    finishSubscriptionLogin.mockRejectedValue(refusal('credential_login: pending'))
    await userEvent.click(await canvas.findByRole('button', { name: 'ログイン' }))
    await expect(canvas.findByText('GHUB-1234')).resolves.toBeVisible()
    await expect(canvas.getByRole('link', { name: 'サインイン画面を開く' })).toHaveAttribute(
      'href',
      'https://github.com/login/device',
    )
    await waitFor(
      () =>
        expect(finishSubscriptionLogin.mock.calls.map(([request]) => request.callbackUrl)).toEqual([
          'device',
        ]),
      { timeout: 5000 },
    )
  }}
>
  {@render screen()}
</Story>

<Story
  name="A refused sign-in can be started again at once"
  asChild
  beforeEach={() => {
    useSettings({ credentials: [] })
    startSubscriptionLogin.mockClear()
    return () => startSubscriptionLogin.mockReset()
  }}
  parameters={at({ section: 'credentials', provider: 'github-copilot' })}
  play={async ({ canvas }) => {
    startSubscriptionLogin.mockRejectedValueOnce(refusal('credential_login: invalid_domain'))
    const domain = await canvas.findByRole('textbox', { name: 'Enterprise ドメイン（任意）' })
    await userEvent.type(domain, 'not a domain')
    await userEvent.click(canvas.getByRole('button', { name: 'ログイン' }))
    await expect(
      canvas.findByText(/Enterprise ドメインの形式が正しくありません/),
    ).resolves.toBeVisible()
    await userEvent.clear(domain)
    await userEvent.type(domain, 'company.ghe.com')
    await userEvent.click(await canvas.findByRole('button', { name: 'ログイン' }))
    await expect(canvas.findByText('GHUB-1234')).resolves.toBeVisible()
    await expect(startSubscriptionLogin.mock.lastCall?.[0].enterpriseDomain).toBe('company.ghe.com')
  }}
>
  {@render screen()}
</Story>

<Story
  name="Device sign-in stops checking once it expires"
  asChild
  beforeEach={() => {
    useSettings({ credentials: [] })
    credentialChanged.mockClear()
    finishSubscriptionLogin.mockClear()
    return () => finishSubscriptionLogin.mockReset()
  }}
  parameters={at({ section: 'credentials', provider: 'xai' })}
  play={async ({ canvas }) => {
    const check = Promise.withResolvers<never>()
    finishSubscriptionLogin
      .mockReturnValueOnce(check.promise)
      .mockRejectedValue(refusal('credential_login: expired'))
    await userEvent.click(await canvas.findByRole('button', { name: 'ログイン' }))
    await canvas.findByText('ABCD-EFGH')
    await waitFor(() => expect(finishSubscriptionLogin).toHaveBeenCalledOnce(), { timeout: 5000 })
    await expect(canvas.getByRole('button', { name: 'キャンセル' })).toBeEnabled()
    check.reject(refusal('credential_login: pending'))
    await expect(
      canvas.findByText(/有効期限が切れました/, {}, { timeout: 5000 }),
    ).resolves.toBeVisible()
    await expect(canvas.queryByText('ABCD-EFGH')).toBeNull()
    await expect(canvas.getByRole('button', { name: 'ログイン' })).toBeEnabled()
    await expect(credentialChanged).toHaveBeenCalledOnce()
    await new Promise((resolve) => setTimeout(resolve, 3500))
    await expect(finishSubscriptionLogin).toHaveBeenCalledTimes(2)
  }}
>
  {@render screen()}
</Story>

<Story
  name="Replay subscription finish after leaving credentials"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({ credentials: [] })
    credentialChanged.mockClear()
    finishSubscriptionLogin.mockClear()
    return () => finishSubscriptionLogin.mockReset()
  }}
  parameters={at({ section: 'credentials', provider: 'openai' })}
  play={async ({ canvas }) => {
    const lost = Promise.withResolvers<never>()
    finishSubscriptionLogin.mockReturnValueOnce(lost.promise)
    const callback = () => canvas.findByRole('textbox', { name: /リダイレクト/ })
    const url = 'http://127.0.0.1:1455/auth/callback?code=storybook'
    const submit = () => canvas.getByRole('button', { name: 'ログインを完了' })
    await userEvent.click(await canvas.findByRole('button', { name: 'ログイン' }))
    await userEvent.type(await callback(), url)
    await userEvent.click(submit())
    await waitFor(() => expect(finishSubscriptionLogin).toHaveBeenCalledOnce())
    await userEvent.click(canvas.getByRole('button', { name: '変更履歴' }))
    lost.reject(new Error('Lost registration receipt'))
    await canvas.findByText('ログインが完了したか分かりません')
    await waitFor(() => expect(credentialChanged).toHaveBeenCalledOnce())
    await userEvent.click(canvas.getByRole('button', { name: '認証情報' }))
    await userEvent.click(
      within(await canvas.findByRole('article', { name: 'OpenAI' })).getByRole('button', {
        name: 'OpenAI の設定',
      }),
    )
    await expect(await callback()).toHaveValue('')
    await expect(submit()).toBeDisabled()
    await userEvent.type(await callback(), url)
    await userEvent.click(submit())
    await canvas.findByText('ChatGPT でログインしました')
    const [first, retry] = finishSubscriptionLogin.mock.calls
    await expect(first?.[0].expectedCredentialId).toBeNull()
    await expect(retry).toEqual(first)
    await expect(finishSubscriptionLogin).toHaveBeenCalledTimes(2)
    await expect(canvas.queryByRole('textbox', { name: /リダイレクト/ })).toBeNull()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Revocation acknowledged only by metadata"
  tags={['!dev']}
  asChild
  beforeEach={data()}
  parameters={at({ section: 'credentials' })}
  play={async ({ canvas }) => {
    const row = credentialRows.find((item) => item.provider === 'anthropic')
    if (!row) throw new Error('Missing credential')
    revokeReviewedCredential.mockRejectedValueOnce(new Error('Lost revocation receipt'))
    readCredentials.mockResolvedValueOnce([{ ...row, status: 'revoked' }])
    const table = within(await canvas.findByRole('region', { name: '登録済みの認証情報' }))
    await userEvent.click(
      within(await table.findByRole('row', { name: /Anthropic/ })).getByRole('button', {
        name: '失効',
      }),
    )
    const confirm = within(await canvas.findByRole('alertdialog')).getByRole('button', {
      name: '失効',
    })
    await waitFor(() => expect(confirm).toBeEnabled())
    await userEvent.click(confirm)
    await canvas.findByText('失効させましたが、後処理の完了を確認できませんでした')
  }}
>
  {@render screen()}
</Story>

<Story
  name="MCP servers"
  asChild
  beforeEach={data({
    mcpServers: mcpServerRows.filter((server) => server.serverId !== mcpIds.githubServer),
  })}
  parameters={{
    ...at({ section: 'mcp' }),
    docs: {
      description: {
        story:
          'Shared MCP server catalog: server icons (brand PNG or deterministic monogram), live connection state, tool counts, and dialog-first connect actions.',
      },
    },
  }}
>
  {@render screen()}
</Story>

<Story
  name="MCP connector registration"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    addMcpServer.mockClear()
    beginMcpOAuth.mockClear()
    launchMcpAuthorization.mockClear()
    useSettings({ mcpServers: [], mcpSummaries: {} })
  }}
  parameters={at({ section: 'mcp' })}
  play={async ({ canvas }) => {
    const catalog = within(await canvas.findByRole('region', { name: 'コネクター' }))
    await expect(catalog.getAllByRole('listitem')).toHaveLength(10)
    for (const name of [
      'GitHub',
      'Linear',
      'Notion',
      'Vercel',
      'Supabase',
      'Figma',
      'Sentry',
      'Atlassian',
      'Stripe',
      'Cloudflare',
    ]) {
      await expect(catalog.getByText(name)).toBeVisible()
    }
    await userEvent.click(catalog.getByRole('button', { name: 'GitHub に接続' }))
    await expect(addMcpServer).toHaveBeenCalledOnce()
    await expect(addMcpServer).toHaveBeenCalledWith({
      name: 'GitHub',
      endpoint: 'https://api.githubcopilot.com/mcp/',
    })
    await waitFor(() => expect(beginMcpOAuth).toHaveBeenCalledOnce())
    await waitFor(() =>
      expect(launchMcpAuthorization.mock.calls).toEqual([
        [expect.stringMatching(/^https:\/\/github\.com\/login\/oauth\/authorize\?/u)],
      ]),
    )
    await expect(
      canvas.queryByRole('textbox', { name: 'エンドポイント URL' }),
    ).not.toBeInTheDocument()
  }}
>
  {@render screen()}
</Story>

<Story
  name="MCP GitHub connected"
  asChild
  beforeEach={data({
    mcpServers: mcpServerRows.map((server) =>
      server.serverId === mcpIds.githubServer
        ? {
            ...server,
            endpoint: 'https://api.githubcopilot.com/mcp/',
            enabled: true,
            inspectionError: null,
          }
        : server,
    ),
    mcpSummaries: {
      ...mcpServerSummaries,
      [mcpIds.githubServer]: { authStatus: 'connected', activeToolCount: 1, totalToolCount: 1 },
    },
  })}
  parameters={at({ section: 'mcp' })}
  play={async ({ canvas }) => {
    const catalog = within(await canvas.findByRole('region', { name: 'コネクター' }))
    const github = within(catalog.getByRole('listitem', { name: 'GitHub' }))
    await expect(github.getByText('接続済み')).toBeVisible()
    await expect(github.queryByRole('button')).not.toBeInTheDocument()
  }}
>
  {@render screen()}
</Story>

<Story
  name="MCP connect dialog"
  asChild
  beforeEach={data()}
  parameters={{
    ...at({ section: 'mcp' }),
    docs: {
      description: {
        story:
          'Dialog-first connection modal: clicking MCP サーバーを接続 opens the modal to register an endpoint and start OAuth 2.1 in a centered popup.',
      },
    },
  }}
  play={async ({ canvas }) => {
    const trigger = await canvas.findByRole('button', { name: 'MCP サーバーを接続' })
    await userEvent.click(trigger)
    const modal = within(await canvas.findByRole('dialog', { name: 'MCP サーバーを接続' }))
    await expect(modal.getByRole('textbox', { name: '表示名' })).toBeVisible()
    await expect(modal.getByRole('textbox', { name: 'エンドポイント URL' })).toBeVisible()
    await expect(modal.getByRole('button', { name: '接続' })).toBeVisible()
  }}
>
  {@render screen()}
</Story>

<Story
  name="MCP connect dialog reopens blank"
  tags={['!dev']}
  asChild
  beforeEach={data()}
  parameters={at({ section: 'mcp' })}
  play={async ({ canvas }) => {
    const reopen = async () => {
      await userEvent.click(await canvas.findByRole('button', { name: 'MCP サーバーを接続' }))
      return canvas.findByRole('dialog', { name: 'MCP サーバーを接続' })
    }
    const first = await reopen()
    await userEvent.type(within(first).getByRole('textbox', { name: '表示名' }), 'Draft')
    await userEvent.click(within(first).getByRole('button', { name: 'キャンセル' }))
    await waitFor(() =>
      expect(canvas.queryByRole('dialog', { name: 'MCP サーバーを接続' })).toBeNull(),
    )
    const second = await reopen()
    await expect(within(second).getByRole('textbox', { name: '表示名' })).toHaveValue('')
  }}
>
  {@render screen()}
</Story>

<Story
  name="MCP server detail"
  asChild
  beforeEach={data()}
  parameters={{
    ...at({ section: 'mcp', serverId: mcpIds.linearServer }),
    docs: {
      description: {
        story:
          'MCP server detail with server icon, OAuth reconnect modal button, active credentials, and agent-free vetted tool sync toggles.',
      },
    },
  }}
>
  {@render screen()}
</Story>

<Story
  name="MCP server needs reauthentication"
  asChild
  beforeEach={() => {
    const detail = mcpServerDetails[mcpIds.linearServer]
    if (!detail) throw new Error('Missing Linear server fixture')
    useSettings({
      mcpDetails: {
        [mcpIds.linearServer]: {
          ...detail,
          server: { ...detail.server, inspectionError: 'mcp_catalog_invalid' },
          credentials: detail.credentials.map((item) => ({
            ...item,
            status: 'needs_reauth' as const,
          })),
        },
      },
    })
  }}
  parameters={at({ section: 'mcp', serverId: mcpIds.linearServer })}
  play={async ({ canvas }) => {
    await expect((await canvas.findAllByText('再ログインが必要'))[0]).toBeVisible()
    await expect(canvas.getByRole('button', { name: '再接続' })).toBeVisible()
    await expect(
      canvas.getByText(
        'MCP サーバーが返したツール一覧を読み取れませんでした。サーバーの提供元に確認してください。',
      ),
    ).toBeVisible()
    await expect(canvas.queryByText('mcp_catalog_invalid')).toBeNull()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Keep selected tools after leaving an MCP server"
  asChild
  beforeEach={data()}
  parameters={at({ section: 'mcp', serverId: mcpIds.linearServer })}
  play={async ({ canvas }) => {
    const tool = () => canvas.findByRole('checkbox', { name: 'search_issues を有効にする' })
    const saved = (await tool()).matches(':checked')
    await userEvent.click(await tool())
    await userEvent.click(canvas.getByRole('button', { name: 'MCP サーバーの一覧へ戻る' }))
    await waitFor(() => expect(canvas.queryByRole('checkbox')).toBeNull())
    await userEvent.click(await canvas.findByRole('button', { name: /Linear/ }))
    await expect((await tool()).matches(':checked')).toBe(!saved)
  }}
>
  {@render screen()}
</Story>

<Story
  name="MCP server edit confirmation"
  asChild
  beforeEach={data()}
  parameters={at({ section: 'mcp', serverId: mcpIds.linearServer })}
  play={async ({ canvas }) => {
    const name = await canvas.findByRole('textbox', { name: '表示名' })
    const endpoint = canvas.getByRole('textbox', { name: 'エンドポイント URL' })
    const save = canvas.getByRole('button', { name: '保存' })
    await expect(save).toBeDisabled()
    await fireEvent.input(name, { target: { value: ' Linear  ' } })
    await expect(save).toBeDisabled()
    await fireEvent.input(name, { target: { value: 'チームの Linear' } })
    await expect(save).toBeEnabled()
    await fireEvent.input(endpoint, { target: { value: 'https://example.com/mcp' } })
    await userEvent.click(save)
    const dialog = await canvas.findByRole('alertdialog', { name: '接続先を変更しますか？' })
    await expect(dialog).toHaveTextContent('以前の認証情報とツールの割り当てが削除されます')
    await userEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
    await waitFor(() => expect(canvas.queryByRole('alertdialog')).toBeNull())
    await expect(name).toHaveValue('チームの Linear')
    await expect(endpoint).toHaveValue('https://example.com/mcp')
    await expect(save).toBeEnabled()
  }}
>
  {@render screen()}
</Story>

<Story
  name="MCP OAuth consent"
  asChild
  beforeEach={() => {
    useSettings({})
    beginMcpOAuth.mockClear()
    launchMcpAuthorization.mockClear()
    cancelMcpOAuth.mockClear()
    mcpCatalog.mockClear()
    mcpServerDetail.mockClear()
  }}
  parameters={{
    ...at({ section: 'mcp', serverId: mcpIds.linearServer }),
    docs: {
      description: {
        story: 'Reconnecting opens the provider immediately, without an intermediate action.',
      },
    },
  }}
  play={async ({ canvas }) => {
    const startButton = await canvas.findByRole('button', { name: '再接続' })
    await userEvent.click(startButton)
    await waitFor(() => expect(beginMcpOAuth).toHaveBeenCalledOnce())
    const modal = within(await canvas.findByRole('dialog', { name: 'Linear に接続' }))
    await waitFor(() =>
      expect(launchMcpAuthorization.mock.calls).toEqual([
        [expect.stringMatching(/^https:\/\/auth\.linear\.app\/authorize\?/u)],
      ]),
    )
    await expect(modal.queryByRole('link', { name: '認可ページを開く' })).toBeNull()
    await expect(modal.queryByText('認可内容の確認')).toBeNull()
    await expect(modal.queryByText('https://kodama.ishayato.net/oauth/mcp-client.json')).toBeNull()
    await modal.findByText('連携先での認可を待っています。')
  }}
>
  {@render screen()}
</Story>

<Story
  name="MCP OAuth dialog closes during preparation"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    beginMcpOAuth.mockClear()
    cancelMcpOAuth.mockClear()
    launchMcpAuthorization.mockClear()
  }}
  parameters={at({ section: 'mcp', serverId: mcpIds.linearServer })}
  play={async ({ canvas }) => {
    const prepare = beginMcpOAuth.getMockImplementation()
    if (!prepare) throw new Error('Missing OAuth preparation fixture')
    const gate = Promise.withResolvers<void>()
    beginMcpOAuth.mockImplementationOnce(async (request) => {
      await gate.promise
      return prepare(request)
    })
    await userEvent.click(await canvas.findByRole('button', { name: '再接続' }))
    const dialog = await canvas.findByRole('dialog', { name: 'Linear に接続' })
    await waitFor(() => expect(beginMcpOAuth).toHaveBeenCalledOnce())
    await userEvent.click(within(dialog).getByRole('button', { name: '閉じる' }))
    await waitFor(() => expect(canvas.queryByRole('dialog', { name: 'Linear に接続' })).toBeNull())
    gate.resolve()
    await waitFor(() => expect(cancelMcpOAuth).toHaveBeenCalledOnce())
    await expect(cancelMcpOAuth).toHaveBeenCalledWith({
      issuer: 'https://auth.linear.app',
      authorizationUrl: expect.stringContaining('state=storybook-oauth-state'),
    })
    await expect(launchMcpAuthorization).not.toHaveBeenCalled()
  }}
>
  {@render screen()}
</Story>

<Story
  name="MCP OAuth consent cancel"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    beginMcpOAuth.mockClear()
    cancelMcpOAuth.mockClear()
  }}
  parameters={at({ section: 'mcp', serverId: mcpIds.linearServer })}
  play={async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: '再接続' }))
    const modal = within(await canvas.findByRole('dialog', { name: 'Linear に接続' }))
    await modal.findByText('連携先での認可を待っています。')
    const launch = launchMcpAuthorization.mock.calls.at(-1)
    await userEvent.click(modal.getByRole('button', { name: '連携先をもう一度開く' }))
    await expect(launchMcpAuthorization.mock.calls.slice(-2)).toEqual([launch, launch])
    await expect(beginMcpOAuth).toHaveBeenCalledOnce()
    await userEvent.click(modal.getByRole('button', { name: 'キャンセル' }))
    await waitFor(() => expect(cancelMcpOAuth).toHaveBeenCalledOnce())
    await canvas.findByText('接続を中止しました')
    await waitFor(() => expect(canvas.queryByRole('dialog', { name: 'Linear に接続' })).toBeNull())
  }}
>
  {@render screen()}
</Story>

<Story
  name="MCP server with many tools"
  asChild
  beforeEach={() => {
    const detail = mcpServerDetails[mcpIds.linearServer]
    const [tool] = detail?.tools ?? []
    if (!detail || !tool) throw new Error('Missing Linear server fixture')
    useSettings({
      mcpDetails: {
        [mcpIds.linearServer]: {
          ...detail,
          tools: Array.from({ length: 90 }, (_, index) => ({
            ...tool,
            toolId: `019abf00-0000-7000-9000-${String(index).padStart(12, '0')}`,
            remoteName:
              index === 7
                ? 'create_pull_request_review_comment_on_multiline_range_with_suggestions'
                : `${index % 2 ? 'list' : 'create'}_resource_${index}`,
          })),
          enabledToolIds: [],
        },
      },
    })
    disconnectMcpCredential.mockClear()
  }}
  parameters={at({ section: 'mcp', serverId: mcpIds.linearServer })}
  play={async ({ canvas }) => {
    const search = await canvas.findByRole('searchbox', { name: 'ツールを検索' })
    await userEvent.type(search, 'PULL_request')
    await expect(canvas.getAllByRole('checkbox')).toHaveLength(1)
    await userEvent.click(canvas.getByRole('button', { name: '表示中を選択' }))
    await expect(canvas.getByText('90件中1件を選択中')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'ツールの検索をクリア' }))
    await expect(canvas.getAllByRole('checkbox')).toHaveLength(90)
    await expect(canvas.getByText('90件中1件を選択中')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '切断' }))
    await expect(disconnectMcpCredential).not.toHaveBeenCalled()
    await userEvent.click(await canvas.findByRole('button', { name: '切断する' }))
    await waitFor(() => expect(disconnectMcpCredential).toHaveBeenCalledOnce())
  }}
>
  {@render screen()}
</Story>

<Story
  name="MCP server edits last until the server revision changes"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    const saved = mcpServerDetails[mcpIds.linearServer]
    if (!saved) throw new Error('Missing Linear fixture')
    let current = $state.raw(saved)
    const query = mcpServerDetail(mcpIds.linearServer)
    mcpServerDetail.mockReturnValue({
      ...query,
      get current() {
        return current
      },
    })
    changeLinear = (server, enabledToolIds = current.enabledToolIds) => {
      const updatedAt = current.server.updatedAt + 1
      current = {
        ...current,
        server: { ...current.server, updatedAt, ...server },
        enabledToolIds,
      }
    }
    return () => mcpServerDetail.mockReset()
  }}
  parameters={at({ section: 'mcp', serverId: mcpIds.linearServer })}
  play={async ({ canvas }) => {
    const name = await canvas.findByRole('textbox', { name: '表示名' })
    const tool = canvas.getByRole('checkbox', { name: 'get_issue を有効にする' })
    changeLinear({ name: 'Linear EU' }, [])
    await waitFor(() => expect(name).toHaveValue('Linear EU'))
    await expect(
      canvas.getByRole('checkbox', { name: 'search_issues を有効にする' }),
    ).not.toBeChecked()

    await userEvent.clear(name)
    await userEvent.type(name, 'My draft')
    changeLinear({ enabled: false }, [mcpIds.searchIssuesTool])
    const use = canvas.getByRole('switch', { name: 'このサーバーを使う' })
    await waitFor(() => expect(use).not.toBeChecked())
    await expect(name).toHaveValue('My draft')
    await expect(canvas.getByRole('checkbox', { name: 'search_issues を有効にする' })).toBeChecked()

    await userEvent.click(tool)
    changeLinear({ enabled: true }, [])
    await waitFor(() => expect(use).toBeChecked())
    await expect(tool).toBeChecked()
    await expect(canvas.getByRole('checkbox', { name: 'search_issues を有効にする' })).toBeChecked()

    changeLinear({ name: 'My draft', enabled: false }, [
      mcpIds.getIssueTool,
      mcpIds.searchIssuesTool,
    ])
    await waitFor(() => expect(use).not.toBeChecked())
    changeLinear({ name: 'Linear US' }, [])
    await waitFor(() => expect(name).toHaveValue('Linear US'))
    await expect(tool).not.toBeChecked()

    await userEvent.type(name, ' draft')
    await userEvent.click(tool)
    changeLinear({ revision: 99 })
    await waitFor(() => expect(name).toHaveValue('Linear US'))
    await expect(tool).not.toBeChecked()
  }}
>
  {@render screen()}
</Story>

<Story
  name="MCP tool sync"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    syncMcpServer.mockClear()
    mcpServerDetail.mockClear()
  }}
  parameters={at({ section: 'mcp', serverId: mcpIds.linearServer })}
  play={async ({ canvas }) => {
    const table = within(await canvas.findByRole('region', { name: 'ツールの利用設定' }))
    await expect(canvas.queryByText(/Search Linear issues/)).toBeNull()
    await expect(table.queryByText(/^mcp_/)).toBeNull()
    const apply = canvas.getByRole('button', { name: '変更を反映' })
    await expect(apply).toBeDisabled()
    const write = canvas.getByRole('switch', { name: /書き込み操作を許可/ })
    await expect(write).toBeChecked()
    await userEvent.click(write)
    await expect(canvas.queryByRole('combobox')).toBeNull()
    await expect(table.getByRole('checkbox', { name: 'raw_webhook を有効にする' })).toBeDisabled()
    const issue = table.getByRole('checkbox', { name: 'get_issue を有効にする' })
    await expect(issue).not.toBeChecked()
    await userEvent.click(table.getByText('get_issue'))
    await expect(issue).toBeChecked()
    await userEvent.click(apply)
    await waitFor(() => expect(syncMcpServer).toHaveBeenCalledOnce())
    await expect(syncMcpServer.mock.calls[0]?.[0]).toEqual({
      serverId: mcpIds.linearServer,
      discover: false,
      toolIds: [mcpIds.searchIssuesTool, mcpIds.getIssueTool],
      readOnly: true,
    })
  }}
>
  {@render screen()}
</Story>

<Story
  name="Preset card visibility and update"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    applyAgentPreset.mockClear()
    const kodamaQuery = agentConfig(ids.kodama)
    const researchQuery = agentConfig(ids.research)
    const researchWithPreset = researchQuery.current?.config
      ? {
          ...researchQuery.current,
          config: {
            ...researchQuery.current.config,
            settings: {
              ...researchQuery.current.config.settings,
              preset: { id: 'agent-architect', version: 0 },
            },
          },
        }
      : researchQuery.current
    agentConfig.mockImplementation((agentId: string) => {
      if (agentId !== ids.research) return kodamaQuery
      return {
        ...researchQuery,
        get current() {
          return researchWithPreset
        },
      }
    })
    return () => {
      agentConfig.mockReset()
      applyAgentPreset.mockClear()
    }
  }}
  parameters={at({ section: 'agents', agentId: ids.kodama })}
  play={async ({ canvas }) => {
    await canvas.findByRole('heading', { name: 'Kodama' })
    expect(canvas.queryByRole('heading', { name: 'プリセット' })).toBeNull()

    await userEvent.click(canvas.getByRole('button', { name: 'エージェントの一覧へ戻る' }))
    await userEvent.click(await canvas.findByRole('link', { name: 'research' }))
    await expect(await canvas.findByText('更新あり')).toBeVisible()
    const update = canvas.getByRole('button', { name: '最新に更新' })
    await userEvent.click(update)
    const review = await canvas.findByRole('alertdialog')
    await expect(review).toHaveAccessibleDescription(/設定履歴からは戻せません/)
    await userEvent.click(within(review).getByRole('button', { name: 'キャンセル' }))
    await expect(applyAgentPreset).not.toHaveBeenCalled()
    await userEvent.click(update)
    await userEvent.click(await canvas.findByRole('button', { name: '更新する' }))
    await waitFor(() => expect(applyAgentPreset).toHaveBeenCalledOnce())
    expect(applyAgentPreset.mock.calls[0]?.[0]).toMatchObject({
      agentId: ids.research,
      presetId: 'agent-architect',
    })
  }}
>
  {@render screen()}
</Story>

<Story
  name="Dedicated agent preset card"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    applyAgentPreset.mockClear()
    const memoryQuery = agentConfig(ids.memory)
    const memoryWithPreset = memoryQuery.current?.config
      ? {
          ...memoryQuery.current,
          config: {
            ...memoryQuery.current.config,
            settings: {
              ...memoryQuery.current.config.settings,
              preset: { id: 'memory-agent', version: 1 },
            },
          },
        }
      : memoryQuery.current
    agentConfig.mockReturnValue({
      ...memoryQuery,
      get current() {
        return memoryWithPreset
      },
    })
    return () => {
      agentConfig.mockReset()
      applyAgentPreset.mockClear()
    }
  }}
  parameters={at({ section: 'agents', agentId: ids.memory })}
  play={async ({ canvas }) => {
    await canvas.findByRole('heading', { name: 'メモ鳥', level: 4 })
    await expect(await canvas.findByRole('article', { name: 'メモ鳥' })).toBeVisible()
    await expect(canvas.queryByText('更新あり')).toBeNull()
    await userEvent.click(canvas.getByRole('button', { name: '再同期' }))
    await userEvent.click(await canvas.findByRole('button', { name: '再同期する' }))
    await waitFor(() => expect(applyAgentPreset).toHaveBeenCalledOnce())
    expect(applyAgentPreset.mock.calls[0]?.[0]).toMatchObject({
      agentId: ids.memory,
      presetId: 'memory-agent',
    })
  }}
>
  {@render screen()}
</Story>

<Story
  name="Provider search model"
  tags={['!dev']}
  asChild
  beforeEach={() => {
    useSettings({})
    setProviderSearchModel.mockClear()
  }}
  parameters={at({ section: 'credentials', provider: 'openai' })}
  play={async ({ canvas }) => {
    await canvas.findByRole('heading', { name: 'OpenAI' })
    const trigger = await canvas.findByRole('button', { name: /検索用モデル/ })
    await userEvent.click(trigger)
    const option = await within(document.body).findByRole('option', { name: /GPT-5 mini/ })
    await userEvent.click(option)
    await waitFor(() =>
      expect(setProviderSearchModel).toHaveBeenCalledWith({
        provider: 'openai',
        searchModel: 'gpt-5-mini',
      }),
    )
  }}
>
  {@render screen()}
</Story>
