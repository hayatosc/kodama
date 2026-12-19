<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import { expect, userEvent, waitFor } from 'storybook/test'
  import { Toaster } from '#shared/ui/toast/index.js'
  import {
    attachMcpCredential,
    beginMcpOAuth,
    launchMcpAuthorization,
  } from '#testing/settings-remote.js'
  import { mcpIds, useSettings } from '#testing/settings.js'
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
    sveltekit_experimental: {
      state: {
        page: {
          url: new URL(
            `/auth/mcp/connect?server=${mcpIds.linearServer}&request=${mcpIds.chatRequest}`,
            location.href,
          ),
        },
      },
    },
  }}
  play={async ({ canvas }) => {
    await canvas.findByRole('heading', { name: 'Linear' })
    await expect(canvas.getByText('チャットからのツール取得リクエストに紐付きます')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '既存の認証情報で再開' }))
    await waitFor(() =>
      expect(attachMcpCredential).toHaveBeenCalledWith({
        requestId: mcpIds.chatRequest,
        credentialId: mcpIds.linearCredential,
      }),
    )
    await canvas.findByText(/チャットから依頼されたツール一覧の取得も完了し/)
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
  parameters={{
    sveltekit_experimental: {
      state: {
        page: {
          url: new URL(`/auth/mcp/connect?server=${mcpIds.githubServer}`, location.href),
        },
      },
    },
  }}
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
  parameters={{
    sveltekit_experimental: {
      state: {
        page: {
          url: new URL(`/auth/mcp/connect?server=${mcpIds.githubServer}`, location.href),
        },
      },
    },
  }}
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
  name="Origin not configured"
  asChild
  beforeEach={() => useSettings({ mcpClientMetadata: null })}
  parameters={{
    sveltekit_experimental: {
      state: {
        page: {
          url: new URL(`/auth/mcp/connect?server=${mcpIds.githubServer}`, location.href),
        },
      },
    },
  }}
>
  {@render connectScreen()}
</Story>
