import { activityOf } from '#entities/activity/index.js'
import { DEDICATED_IDENTITY } from '#entities/agent/index.js'
import {
  isSavable,
  modelOptions,
  providerOptions,
  type createWorkspaceReads,
} from '#widgets/app-shell/index.js'
import type { createSettingsEditor } from '#pages/agent-chat/@x/app-shell.js'
import type { SidebarAgent } from '#widgets/agent-sidebar/index.js'
import type { AgentSettingsEdit } from './agent-settings.svelte.js'
import type { AgentCatalog, AgentSummary } from '@kodama/agents/protocol'

type OperationsQuery = ReturnType<ReturnType<typeof createWorkspaceReads>['operations']>
type SettingsEditor = ReturnType<typeof createSettingsEditor<AgentSettingsEdit>>

interface AgentProfileInput {
  current(): SidebarAgent | undefined
  operations(): OperationsQuery | undefined
  readable(): string | undefined
  catalog(): { readonly current?: AgentCatalog | undefined }
  editing(): SettingsEditor | undefined
  summaries(): readonly AgentSummary[]
  disabled(): boolean
  retryOperations: () => void
  onrename(): ((displayName: string) => Promise<boolean>) | undefined
}

export function agentProfileView(input: AgentProfileInput) {
  const current = input.current()
  const operations = input.operations()
  const catalog = input.catalog().current
  const editing = input.editing()
  return {
    agent: current
      ? {
          displayName: current.displayName,
          ...(current.slug === undefined ? {} : { slug: current.slug }),
          status: current.status,
          avatar: current.avatar,
        }
      : {
          displayName: '',
          status: 'live' as const,
          avatar: { ...DEDICATED_IDENTITY, pose: 'idle' as const },
        },
    tasks: operations?.current?.tasks ?? [],
    operationsState: !input.readable()
      ? ('unsupported' as const)
      : operations?.error
        ? ('error' as const)
        : operations?.current
          ? ('ready' as const)
          : ('loading' as const),
    retryOperations: input.retryOperations,
    moreMemories: operations?.current?.moreMemories ?? false,
    providers: catalog && editing ? providerOptions(catalog, editing.base.edit.provider) : [],
    models:
      catalog && editing ? modelOptions(catalog, editing.draft.provider, editing.base.edit) : [],
    activity: (operations?.current?.notifications ?? []).map((notification) =>
      activityOf(notification, { agents: input.summaries(), mcpTools: catalog?.mcpTools }),
    ),
    memories: operations?.current?.memories ?? [],
    disabled: input.disabled(),
    modelUnavailable: Boolean(catalog && editing && !isSavable(catalog, editing.draft)),
    saveConflict: editing?.conflict ?? false,
    retrySave: editing?.retryNeeded ? () => editing?.retry() : undefined,
    onresolveconflict: (keep: boolean) => editing?.resolve(keep),
    onrename: input.onrename(),
  }
}
