import { SvelteSet } from 'svelte/reactivity'
import { formatFailureReason } from '#shared/api/failure.js'
import { toast } from '#shared/ui/toast/index.js'
import {
  loadWorkspaceMemories,
  mutateWorkspaceMemory,
  openWorkspaceMemorySource,
} from '#widgets/app-shell/index.js'
import { createMemoryListEpoch } from './memory-panel.js'
import type { WorkspaceMemoryView } from '@kodama/agents/protocol'

export const MEMORY_CONTENT_LIMIT = 2_000

interface WorkspaceMemoriesQuery {
  current?:
    | {
        memories: WorkspaceMemoryView[]
        nextBefore?: string
        sharedScopes?: string[]
      }
    | undefined
  refresh(): Promise<unknown>
}

export class WorkspaceMemoryDialogModel {
  editingMemory = $state<string | undefined>(undefined)
  editMemoryContent = $state('')
  editMemoryScope = $state('')
  saving = $state(false)
  more = $state<WorkspaceMemoryView[]>([])
  next = $state<string | undefined>(undefined)
  loadingMore = $state(false)
  error = $state<string | undefined>(undefined)
  sourceOpen = $state<string | undefined>(undefined)
  sourceLoading = $state(false)
  sourceQuote = $state<string | undefined>(undefined)
  sourceConversationName = $state<string | undefined>(undefined)
  sourceError = $state<string | undefined>(undefined)
  confirmDeleteMemory = $state<string | undefined>(undefined)
  readonly unavailableSources = new SvelteSet<string>()

  readonly memoryTooLong = $derived(this.editMemoryContent.trim().length > MEMORY_CONTENT_LIMIT)
  readonly busy = $derived(this.saving || this.loadingMore)

  #sourceRequest = 0
  readonly #epoch = createMemoryListEpoch()

  readonly #workspaceId: () => string
  readonly #query: () => WorkspaceMemoriesQuery

  constructor(workspaceId: () => string, query: () => WorkspaceMemoriesQuery) {
    this.#workspaceId = workspaceId
    this.#query = query
  }

  get workspaceId(): string {
    return this.#workspaceId()
  }

  get query(): WorkspaceMemoriesQuery {
    return this.#query()
  }

  reset(): void {
    this.#sourceRequest += 1
    this.sourceOpen = undefined
    this.sourceQuote = undefined
    this.sourceConversationName = undefined
    this.sourceError = undefined
    this.sourceLoading = false
    this.editingMemory = undefined
    this.confirmDeleteMemory = undefined
  }

  async initialize(): Promise<void> {
    this.#epoch.invalidate()
    this.loadingMore = false
    this.reset()
    this.unavailableSources.clear()
    this.more = []
    this.next = undefined
    this.error = undefined
    try {
      await this.query.refresh()
      this.next = this.query.current?.nextBefore
    } catch (error) {
      this.error = formatFailureReason(error)
    }
  }

  async refreshList(): Promise<void> {
    this.#epoch.invalidate()
    this.loadingMore = false
    this.error = undefined
    try {
      await this.query.refresh()
      this.more = []
      this.next = this.query.current?.nextBefore
    } catch (error) {
      this.error = formatFailureReason(error)
    }
  }

  async loadMore(): Promise<void> {
    if (this.loadingMore || this.next === undefined) return
    const token = this.#epoch.begin()
    this.loadingMore = true
    this.error = undefined
    try {
      const page = await loadWorkspaceMemories({ workspaceId: this.workspaceId, before: this.next })
      if (!this.#epoch.current(token)) return
      this.more = [...this.more, ...page.memories]
      this.next = page.nextBefore
    } catch (error) {
      if (!this.#epoch.current(token)) return
      this.error = formatFailureReason(error)
    } finally {
      if (this.#epoch.current(token)) this.loadingMore = false
    }
  }

  async openSource(memory: WorkspaceMemoryView): Promise<void> {
    const request = ++this.#sourceRequest
    if (this.sourceOpen === memory.memoryId) {
      this.sourceOpen = undefined
      this.sourceQuote = undefined
      this.sourceConversationName = undefined
      this.sourceError = undefined
      this.sourceLoading = false
      return
    }
    this.sourceOpen = memory.memoryId
    this.sourceQuote = undefined
    this.sourceConversationName = undefined
    this.sourceError = undefined
    this.sourceLoading = true
    try {
      const result = await openWorkspaceMemorySource({
        workspaceId: this.workspaceId,
        memoryId: memory.memoryId,
      })
      if (this.#sourceRequest !== request || this.sourceOpen !== memory.memoryId) return
      if (result.available && result.quote !== undefined) {
        this.sourceQuote = result.quote
        this.sourceConversationName = result.conversationName
      } else {
        this.unavailableSources.add(memory.memoryId)
        this.sourceOpen = undefined
        this.sourceQuote = undefined
      }
    } catch (error) {
      if (this.#sourceRequest !== request || this.sourceOpen !== memory.memoryId) return
      this.sourceError = formatFailureReason(error)
    } finally {
      if (this.#sourceRequest === request) this.sourceLoading = false
    }
  }

  startEdit(memory: WorkspaceMemoryView): void {
    this.confirmDeleteMemory = undefined
    this.editingMemory = memory.memoryId
    this.editMemoryContent = memory.content
    this.editMemoryScope = memory.scope
  }

  async saveEdit(memory: WorkspaceMemoryView): Promise<void> {
    if (this.saving) return
    const content = this.editMemoryContent.trim()
    if (content.length === 0 || this.memoryTooLong) return
    this.saving = true
    try {
      const action = this.editMemoryScope === memory.scope ? 'correct' : 'move'
      const result = await mutateWorkspaceMemory({
        workspaceId: this.workspaceId,
        requestId: crypto.randomUUID(),
        action,
        memoryId: memory.memoryId,
        revision: memory.revision,
        content,
        ...(action === 'move' ? { scope: this.editMemoryScope } : {}),
      })
      if (result.status !== 'applied') {
        toast('メモリを更新できませんでした', {
          description:
            result.reason === 'source_unavailable'
              ? '出典が現在利用できないため更新できませんでした。'
              : '別の更新と競合しました。最新の内容を確認してください。',
          variant: 'destructive',
        })
        await this.refreshList()
        return
      }
      toast('メモリを更新しました')
      this.editingMemory = undefined
      await this.refreshList()
    } catch (error) {
      toast('メモリを更新できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    } finally {
      this.saving = false
    }
  }

  async deleteMemory(memory: WorkspaceMemoryView): Promise<void> {
    if (this.saving) return
    if (this.confirmDeleteMemory !== memory.memoryId) {
      this.confirmDeleteMemory = memory.memoryId
      return
    }
    this.confirmDeleteMemory = undefined
    this.saving = true
    try {
      const result = await mutateWorkspaceMemory({
        workspaceId: this.workspaceId,
        requestId: crypto.randomUUID(),
        action: 'delete',
        memoryId: memory.memoryId,
        revision: memory.revision,
      })
      if (result.status !== 'applied') {
        toast('メモリを削除できませんでした', {
          description: '別の更新と競合しました。最新の内容を確認してください。',
          variant: 'destructive',
        })
        await this.refreshList()
        return
      }
      toast('メモリを削除しました')
      await this.refreshList()
    } catch (error) {
      toast('メモリを削除できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    } finally {
      this.saving = false
    }
  }
}
