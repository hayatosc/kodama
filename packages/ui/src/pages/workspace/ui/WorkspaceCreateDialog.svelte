<script lang="ts">
  import { AgentAvatar, agentIdentity, isListed } from '#entities/agent/index.js'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { WORKSPACE_INSTRUCTIONS_MAX_LENGTH } from '#shared/config/message-limit.js'
  import { lengthIssue } from '#shared/lib/validation.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Checkbox } from '#shared/ui/checkbox/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { Textarea } from '#shared/ui/textarea/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import { createWorkspace } from '../api/workspace.remote.js'
  import type { AgentSummary, WorkspaceView } from '@kodama/agents/protocol'

  let {
    open = $bindable(false),
    agents,
    mainAgentId,
    oncreated,
  }: {
    open?: boolean
    agents: readonly AgentSummary[]
    mainAgentId?: string
    oncreated?: (workspace: WorkspaceView) => void
  } = $props()

  const id = $props.id()
  let name = $state('')
  let instructions = $state('')
  const instructionsIssue = $derived(lengthIssue(instructions, WORKSPACE_INSTRUCTIONS_MAX_LENGTH))
  let selected = $state<string[]>([])
  let saving = $state(false)
  let pendingCreate: { key: string; requestId: string } | undefined
  const activeSelected = $derived(
    selected.filter((id) => candidates.some((agent) => agent.agentId === id)),
  )

  const candidates = $derived(
    agents.filter(
      (agent) => agent.kind === 'working' && agent.status === 'active' && isListed(agent),
    ),
  )

  const blocked = $derived(
    saving ||
      name.trim().length === 0 ||
      instructionsIssue !== undefined ||
      activeSelected.length === 0,
  )

  function toggle(agentId: string): void {
    selected = activeSelected.includes(agentId)
      ? activeSelected.filter((id) => id !== agentId)
      : [...activeSelected, agentId]
  }

  async function submit(): Promise<void> {
    if (blocked) return
    saving = true
    const payload = {
      name: name.trim(),
      instructions: instructions.trim(),
      memberIds: [...activeSelected].sort(),
    }
    const key = JSON.stringify(payload)
    const requestId = pendingCreate?.key === key ? pendingCreate.requestId : crypto.randomUUID()
    pendingCreate = { key, requestId }
    try {
      const created = await createWorkspace({
        requestId,
        name: payload.name,
        ...(payload.instructions.length > 0 ? { instructions: payload.instructions } : {}),
        memberIds: payload.memberIds,
      })
      pendingCreate = undefined
      open = false
      name = ''
      instructions = ''
      selected = []
      oncreated?.(created)
    } catch (error) {
      toast('ワークスペースを作成できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    } finally {
      saving = false
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content closedby={saving ? 'none' : 'any'} showCloseButton={!saving}>
    <Dialog.Header>
      <Dialog.Title>ワークスペースを作成</Dialog.Title>
    </Dialog.Header>
    <form
      class="flex flex-col gap-4"
      onsubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <Field.Root>
        <Field.Label>名前</Field.Label>
        <Input
          bind:value={name}
          disabled={saving}
          maxlength={100}
          placeholder="例: 研究メンバー"
          required
        />
      </Field.Root>
      <Field.Root invalid={instructionsIssue !== undefined}>
        <Field.Label>指示（任意）</Field.Label>
        <Textarea
          bind:value={instructions}
          disabled={saving}
          rows={4}
          placeholder="このワークスペースで守る指示"
          class="min-h-20"
        />
        <Field.Error message={instructionsIssue} />
      </Field.Root>
      <fieldset class="flex flex-col gap-1.5" aria-describedby={`${id}-members`}>
        <legend class="text-sm font-semibold">メンバー</legend>
        <p id={`${id}-members`} class="text-xs text-muted-foreground">1人以上選んでください。</p>
        <div class="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-lg border p-1.5">
          {#each candidates as agent (agent.agentId)}
            {const look = $derived(
              agentIdentity(
                agent.agentId,
                { kind: agent.kind, main: agent.agentId === mainAgentId },
                agent.avatar,
              ),
            )}
            <label
              class="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-accent"
            >
              <Checkbox
                disabled={saving}
                checked={activeSelected.includes(agent.agentId)}
                onchange={() => toggle(agent.agentId)}
              />
              <AgentAvatar {...look} size={32} badge={false} />
              <span class="min-w-0 flex-1 truncate text-sm" title={agent.displayName}>
                {agent.displayName}
              </span>
            </label>
          {/each}
          {#if candidates.length === 0}
            <p class="p-2 text-sm text-muted-foreground">参加できるエージェントがいません。</p>
          {/if}
        </div>
      </fieldset>
      <Dialog.Footer>
        <Dialog.Close variant="secondary" disabled={saving}>キャンセル</Dialog.Close>
        <Button type="submit" disabled={blocked}>作成</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
