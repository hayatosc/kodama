import { SvelteMap } from 'svelte/reactivity'
import { isListed } from '#entities/agent/index.js'
import { createApplyGate, createSettingsEditor } from '#pages/agent-chat/@x/app-shell.js'
import { formatFailureReason } from '#shared/api/failure.js'
import { watch } from '#shared/lib/effects/index.js'
import { toast } from '#shared/ui/toast/index.js'
import {
  agentDetails,
  agentVersions,
  isSavable,
  modelFor,
  rebaseEdit,
  sameEdit,
  saveSettings,
  toolRows,
} from '#widgets/app-shell/index.js'
import type { AgentTool } from '#widgets/profile-panel/index.js'
import type { AgentCatalog, AgentSummary } from '@kodama/agents/protocol'

export type AgentSettingsEdit = { provider: string; modelId: string; tools: AgentTool[] }

type AgentDetails = Awaited<ReturnType<typeof agentDetails>>

interface AgentSettingsInput {
  summaries(): readonly AgentSummary[]
  details(): { readonly current?: AgentDetails | undefined } | undefined
  tools(): { readonly current?: AgentCatalog | undefined }
  currentAgentId(): string | undefined
  selected(): AgentSummary | undefined
  refreshDetails(agentId: string): Promise<unknown>
  onSettingsSaved(): void
}

const SAVE_DELAY_MS = 600

export class AgentSettingsCoordinator {
  readonly input: AgentSettingsInput
  readonly editors = new SvelteMap<
    string,
    ReturnType<typeof createSettingsEditor<AgentSettingsEdit>>
  >()
  readonly applies = createApplyGate(async (agentId) => {
    const versions = agentVersions(agentId)
    await versions.refresh()
    return await versions
  })

  constructor(input: AgentSettingsInput) {
    this.input = input

    watch(
      () => this.input.summaries(),
      (currentSummaries) => {
        for (const row of currentSummaries) {
          if (isListed(row)) continue
          this.editors.get(row.agentId)?.retire()
          this.editors.delete(row.agentId)
        }
      },
    )

    watch(
      () => ({
        loaded: this.input.details()?.current,
        available: this.input.tools().current,
        agentId: this.input.currentAgentId(),
        working: this.input.selected()?.kind === 'working',
      }),
      ({ loaded, available, agentId, working }) => {
        if (!loaded || !available || !agentId) return
        const first = this.versionOf(loaded, available, working)
        const existing = this.editors.get(agentId)
        if (existing) {
          existing.loaded(first)
          return
        }
        this.editors.set(
          agentId,
          createSettingsEditor<AgentSettingsEdit>(
            first,
            sameEdit,
            rebaseEdit,
            async (expectedVersion, edit, requestId) => {
              const stored = await saveSettings({ agentId, requestId, expectedVersion, ...edit })
              if (stored === 'conflict') return stored
              if (stored === 'invalid-assignment') {
                toast('MCP ツールの割り当てが無効です', {
                  description: '無効な選択を解除するか、ツールを再度割り当ててください。',
                  variant: 'destructive',
                })
                return 'rejected'
              }
              if (stored === 'rejected') {
                toast('設定を保存できませんでした', { variant: 'destructive' })
                return stored
              }
              const applyFailed =
                stored.apply.state === 'failed' && stored.apply.appliedVersion < stored.version
              this.applies.saved(agentId, stored.version, applyFailed)
              this.input.onSettingsSaved()
              if (applyFailed) toast('設定を反映できませんでした', { variant: 'destructive' })
              void this.input.refreshDetails(agentId)
              return { version: stored.version, result: applyFailed ? 'unapplied' : 'saved' }
            },
            async () => {
              const query = agentDetails(agentId)
              await this.input.refreshDetails(agentId)
              return this.versionOf(await query, available, working)
            },
            (error) =>
              toast('設定を保存できませんでした', {
                description: formatFailureReason(error),
                variant: 'destructive',
              }),
            SAVE_DELAY_MS,
          ),
        )
      },
    )
  }

  get editing(): ReturnType<typeof createSettingsEditor<AgentSettingsEdit>> | undefined {
    const agentId = this.input.currentAgentId()
    return agentId ? this.editors.get(agentId) : undefined
  }

  versionOf(
    { config, mcpServers }: AgentDetails,
    available: AgentCatalog,
    working: boolean,
  ): { version: number; edit: AgentSettingsEdit } {
    return {
      version: config.version,
      edit: {
        provider: config.settings.model.provider,
        modelId: config.settings.model.modelId,
        tools: working ? toolRows(available, config.settings, mcpServers) : [],
      },
    }
  }

  change(edit: AgentSettingsEdit): void {
    const available = this.input.tools().current
    if (this.editing && available && isSavable(available, edit)) this.editing.change(edit)
  }

  chooseProvider(next: string): void {
    const available = this.input.tools().current
    if (available && this.editing)
      this.change({
        ...this.editing.draft,
        provider: next,
        modelId: modelFor(available, next, this.editing.draft.modelId),
      })
  }

  flushAll(): void {
    for (const editor of this.editors.values()) editor.flush()
  }

  hasUnsaved(): boolean {
    return Array.from(this.editors.values()).some((editor) => editor.unsaved)
  }

  async settleAll(): Promise<void> {
    await Promise.all(Array.from(this.editors.values(), (editor) => editor.settle()))
  }
}
