<script lang="ts">
  import * as SettingsList from '#shared/ui/settings-list/index.js'
  import {
    capabilityRows,
    confirmation,
    CONFIRMATIONS,
    setConfirmation,
    setWriteConfirmation,
    toggleCapability,
    toggleTool,
    WRITE_CONFIRMATIONS,
  } from '../model/capabilities.js'
  import type { AgentTool } from '../model/profile.js'

  let { tools = $bindable(), disabled = false }: { tools: AgentTool[]; disabled?: boolean } =
    $props()

  const capabilities = $derived(capabilityRows(tools))
  const policy = $derived(confirmation(tools))
  const registration = $derived(tools.find((tool) => tool.name === 'mcp_registration'))
  const servers = $derived(tools.filter((tool) => tool.external))
</script>

{#if !capabilities.length && !registration && !servers.length}
  <p role="status" class="px-1 text-sm text-muted-foreground">設定できる機能はありません。</p>
{/if}
{#if capabilities.length}
  <SettingsList.Root heading="基本機能">
    {#each capabilities as row (row.label)}
      <SettingsList.SwitchRow
        label={row.label}
        badge={row.partial ? '一部のみ' : undefined}
        {disabled}
        bind:checked={
          () => row.checked, (enabled) => (tools = toggleCapability(tools, row.names, enabled))
        }
      />
    {/each}
    <SettingsList.SelectRow
      label="実行時の確認"
      placeholder="個別設定"
      options={CONFIRMATIONS}
      {disabled}
      bind:value={() => policy ?? '', (value) => (tools = setConfirmation(tools, value))}
    />
    {#if !policy}
      <p class="px-3 pb-2 text-xs text-muted-foreground">
        変更すると基本機能すべてに適用されます。
      </p>
    {:else if policy === 'allow'}
      <p class="px-3 pb-2 text-xs text-muted-foreground">
        エージェントの作成・削除や、他のエージェントの指示・権限の変更は毎回確認します。
      </p>
    {/if}
  </SettingsList.Root>
{/if}
{#if registration || servers.length}
  <SettingsList.Root heading="外部連携（MCP）">
    {#if registration}
      <SettingsList.SwitchRow
        label="チャットからの登録"
        {disabled}
        bind:checked={
          () => registration.enabled && registration.policy !== 'deny',
          (enabled) => (tools = toggleTool(tools, 'mcp_registration', enabled))
        }
      />
    {/if}
    {#each servers as server (server.name)}
      <SettingsList.SwitchRow
        label={server.description}
        badge={!server.writeConfirmation && server.enabled ? '読み取り専用' : undefined}
        {disabled}
        bind:checked={
          () => server.enabled, (enabled) => (tools = toggleTool(tools, server.name, enabled))
        }
      >
        {#if server.writeConfirmation}
          <SettingsList.SelectRow
            label="書き込みの確認"
            accessibleLabel={`${server.description}の書き込みの確認`}
            options={WRITE_CONFIRMATIONS}
            placeholder="個別設定"
            {disabled}
            bind:value={
              () => (server.writeConfirmation === 'mixed' ? '' : (server.writeConfirmation ?? '')),
              (value) => (tools = setWriteConfirmation(tools, server.name, value))
            }
          />
        {/if}
      </SettingsList.SwitchRow>
    {/each}
  </SettingsList.Root>
{/if}
