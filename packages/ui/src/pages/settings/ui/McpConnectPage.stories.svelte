<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent, waitFor } from 'storybook/test'
  import { Toaster } from '#shared/ui/toast/index.js'
  import {
    attachMcpCredential,
    beginMcpOAuth,
    launchMcpAuthorization,
  } from '#testing/settings-remote.js'
  import { mcpIds, mcpServerDetails, useSettings } from '#testing/settings.js'
  import McpConnectPage from './McpConnectPage.svelte'

  const { Story } = defineMeta({
    title: 'Screens/McpConnectPage',
    component: McpConnectPage,
    parameters: {
      layout: 'fullscreen',
      docs: {
        description: {
          component:
            'Standalone `/auth/mcp/connect` route reached from chat registration or `mcpManage({ operation: "connect" })`.',
        },
      },
    },
  })
</script>

{#snippet connectScreen()}
  <McpConnectPage withToaster={false} />
  <Toaster />
{/snippet}

<Story
  name="Chat registration handoff"
  asChild
  beforeEach={() => {
    useSettings({})
    beginMcpOAuth.mockClear()
    attachMcpCredential.mockClear()
  }}
  parameters={{
    kodamaPath: `/auth/mcp/connect?server=${mcpIds.linearServer}&request=${mcpIds.chatRequest}`,
  }}
  play={async ({ canvas }) => {
    await canvas.findByRole('heading', { name: 'Linear' })
    await expect(canvas.getByText('チャットの依頼を再開します')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '既存の認証情報で再開' }))
    await waitFor(() =>
      expect(attachMcpCredential).toHaveBeenCalledWith({
        requestId: mcpIds.chatRequest,
        credentialId: mcpIds.linearCredential,
      }),
    )
    await canvas.findByText(/チャットから依頼されたツール一覧の取得も完了し/)
    await expect(canvas.queryByRole('button', { name: '既存の認証情報で再開' })).toBeNull()
  }}
>
  {@render connectScreen()}
</Story>

<Story
  name="Choose a credential for a chat request"
  asChild
  beforeEach={() => {
    const detail = mcpServerDetails[mcpIds.linearServer]
    const credential = detail?.credentials[0]
    if (!detail || !credential) throw new Error('Missing Linear credential fixture')
    useSettings({
      mcpDetails: {
        [mcpIds.linearServer]: {
          ...detail,
          credentials: [
            credential,
            {
              ...credential,
              kind: 'mcp_bearer',
              credentialId: '019abf00-0000-7000-8000-000000000099',
            },
          ],
        },
      },
    })
    attachMcpCredential.mockClear()
  }}
  parameters={{
    kodamaPath: `/auth/mcp/connect?server=${mcpIds.linearServer}&request=${mcpIds.chatRequest}`,
  }}
  play={async ({ canvas }) => {
    const resume = await canvas.findByRole('button', { name: '既存の認証情報で再開' })
    await expect(resume).toBeDisabled()
    await userEvent.selectOptions(
      canvas.getByRole('combobox', { name: '使用する認証情報' }),
      '019abf00-0000-7000-8000-000000000099',
    )
    await userEvent.click(resume)
    await waitFor(() =>
      expect(attachMcpCredential).toHaveBeenCalledWith({
        requestId: mcpIds.chatRequest,
        credentialId: '019abf00-0000-7000-8000-000000000099',
      }),
    )
  }}
>
  {@render connectScreen()}
</Story>

<Story
  name="Awaiting OAuth consent"
  asChild
  beforeEach={() => {
    useSettings({})
    beginMcpOAuth.mockClear()
    launchMcpAuthorization.mockClear()
  }}
  parameters={{ kodamaPath: `/auth/mcp/connect?server=${mcpIds.githubServer}` }}
  play={async ({ canvas }) => {
    await canvas.findByRole('heading', { name: 'GitHub' })
    await userEvent.click(canvas.getByRole('button', { name: 'OAuth で接続' }))
    await waitFor(() =>
      expect(launchMcpAuthorization.mock.calls).toEqual([
        [expect.stringMatching(/^https:\/\/github\.com\/login\/oauth\/authorize\?/u)],
      ]),
    )
    await expect(canvas.queryByText('https://github.com/login/oauth')).toBeNull()
  }}
>
  {@render connectScreen()}
</Story>

<Story
  name="Advanced OAuth credentials"
  asChild
  beforeEach={() => useSettings({})}
  parameters={{ kodamaPath: `/auth/mcp/connect?server=${mcpIds.githubServer}` }}
  play={async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'OAuth で接続' }))
    await canvas.findByText('連携先での認可を待っています。')
    await userEvent.click(canvas.getByText(/高度な認証設定/))
    await userEvent.click(canvas.getByText('事前登録 OAuth クライアントを保存'))
    await userEvent.selectOptions(
      canvas.getByRole('combobox', { name: 'トークン認証方式' }),
      'client_secret_basic',
    )
    await expect(await canvas.findByLabelText('クライアントシークレット')).toBeVisible()
  }}
>
  {@render connectScreen()}
</Story>

<Story
  name="Long connection details"
  asChild
  beforeEach={() => {
    const detail = mcpServerDetails[mcpIds.linearServer]
    if (!detail) throw new Error('Missing Linear server fixture')
    useSettings({
      mcpDetails: {
        [mcpIds.linearServer]: {
          ...detail,
          credentials: [],
          server: {
            ...detail.server,
            name: 'Integration'.repeat(8),
            endpoint: `https://example.com/${'project/'.repeat(41)}mcp`,
          },
        },
      },
      mcpClientMetadata: null,
    })
  }}
  parameters={{ kodamaPath: `/auth/mcp/connect?server=${mcpIds.linearServer}` }}
  play={async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: '接続方法を選ぶ' }))
    const dialog = await canvas.findByRole('dialog')
    await expect(dialog.scrollWidth).toBe(dialog.clientWidth)
    await expect(canvas.getByText('OAuth 接続は現在利用できません')).toBeVisible()
  }}
>
  {@render connectScreen()}
</Story>

<Story
  name="Origin not configured"
  asChild
  beforeEach={() => useSettings({ mcpClientMetadata: null })}
  parameters={{ kodamaPath: `/auth/mcp/connect?server=${mcpIds.githubServer}` }}
  play={async ({ canvas }) => {
    await expect(await canvas.findByRole('button', { name: '接続方法を選ぶ' })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'OAuth で接続' })).toBeNull()
  }}
>
  {@render connectScreen()}
</Story>
