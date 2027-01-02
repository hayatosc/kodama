import { goto } from '$app/navigation'
import { resolve } from '$app/paths'
import { page } from '$app/state'
import { tick } from 'svelte'
import { MediaQuery, SvelteMap, SvelteURLSearchParams } from 'svelte/reactivity'
import { fileRequestSource } from '#entities/workspace/index.js'
import { watch } from '#shared/lib/effects/index.js'
import { held } from '#shared/lib/last-value.svelte.js'
import { workspaceFile, workspaceFiles, workspaceWorks } from '#widgets/app-shell/index.js'
import type { createWorkspaceRoomState } from '#entities/workspace/index.js'
import type { WorkspaceFileView } from '@kodama/agents/protocol'

type WorkspaceRoom = ReturnType<typeof createWorkspaceRoomState>

interface WorkspacePanelsDeps {
  workspaceId: () => string
  room: () => WorkspaceRoom
  isDisposed: () => boolean
  focusComposer: (options?: FocusOptions) => void
}

export function createWorkspacePanelsState(deps: WorkspacePanelsDeps) {
  const workRequests = new SvelteMap<string, string>()
  const desktop = new MediaQuery('(width >= 80rem)', false)
  const worksQuery = $derived(workspaceWorks({ workspaceId: deps.workspaceId() }))
  let filesBefore = $state<string | undefined>()
  let olderFiles = $state<WorkspaceFileView[]>([])
  const filesQuery = $derived(
    workspaceFiles(
      filesBefore === undefined
        ? { workspaceId: deps.workspaceId() }
        : { workspaceId: deps.workspaceId(), before: filesBefore },
    ),
  )
  const openWorkId = $derived(page.url.searchParams.get('work') || undefined)
  const workDetailOpen = $derived(openWorkId !== undefined)
  const openFileId = $derived(page.url.searchParams.get('file') || undefined)
  const fileDetailOpen = $derived(openFileId !== undefined)
  const narrowViewer = new MediaQuery('(width < 56rem)', false)
  let expandedFile = $state(false)
  const fileOnly = $derived(fileDetailOpen && (narrowViewer.current || expandedFile))
  const retainedFile = held<string | undefined>(() => openFileId, undefined)
  let fileOrigin: HTMLElement | undefined
  const works = $derived(worksQuery.current ?? [])
  const filesPage = $derived(filesQuery.current ?? [])
  const files = $derived(
    filesBefore === undefined
      ? filesPage
      : [
          ...olderFiles,
          ...filesPage.filter((file) => !olderFiles.some((old) => old.fileId === file.fileId)),
        ],
  )
  let startRequest = $state<string | undefined>()
  let startFiles = $state<string[]>([])
  const selectedFileId = $derived(retainedFile.current)
  const selectedFileQuery = $derived(
    selectedFileId === undefined
      ? undefined
      : workspaceFile({ workspaceId: deps.workspaceId(), fileId: selectedFileId }),
  )
  const selectedFile = $derived(
    selectedFileQuery?.error === undefined ? selectedFileQuery?.current : undefined,
  )
  let panel = $state('members')
  let workPanel = $state<HTMLElement | null>(null)
  let detailsOpen = $state(false)

  watch(
    () => openWorkId,
    () => workPanel?.scrollTo({ top: 0 }),
  )
  const waiting = $derived(
    works.filter((work) => work.status === 'waiting_input' || work.status === 'waiting_approval'),
  )

  function changePanel(next: string): void {
    panel = next
    if (!fileDetailOpen && workDetailOpen && next !== 'work') {
      void goto(resolve('/(app)/workspaces/[workspaceId]', { workspaceId: deps.workspaceId() }), {
        reset: false,
      })
    }
  }

  watch(
    () => ({ epoch: deps.room().workEpoch, workspaceId: deps.room().workspace?.workspaceId }),
    (next) => {
      if (next.workspaceId !== deps.workspaceId()) return
      void worksQuery.refresh().catch(() => undefined)
    },
  )

  watch(
    () => ({ epoch: deps.room().filesEpoch, workspaceId: deps.room().workspace?.workspaceId }),
    (next) => {
      if (next.workspaceId !== deps.workspaceId()) return
      queueMicrotask(() => {
        filesBefore = undefined
        olderFiles = []
      })
      void filesQuery.refresh().catch(() => undefined)
      void selectedFileQuery?.refresh().catch(() => undefined)
    },
  )

  watch(
    () => ({ workId: openWorkId, wide: desktop.current }),
    ({ workId, wide }) => {
      if (workId !== undefined) {
        queueMicrotask(() => {
          panel = 'work'
          detailsOpen = !wide
        })
      }
    },
  )

  watch(
    () => openFileId,
    (id) => {
      if (id === undefined && fileOrigin) {
        const origin = fileOrigin
        fileOrigin = undefined
        void tick().then(() => {
          if (!deps.isDisposed() && !fileDetailOpen) {
            if (origin.isConnected) origin.focus({ preventScroll: true })
            else deps.focusComposer({ preventScroll: true })
          }
        })
      }
    },
  )

  function openFileFrom(file: WorkspaceFileView): void {
    if (!fileDetailOpen && document.activeElement instanceof HTMLElement)
      fileOrigin = document.activeElement
    expandedFile = false
    detailsOpen = false
    const params = new SvelteURLSearchParams(page.url.search)
    params.set('file', file.fileId)
    void goto(
      resolve(`/(app)/workspaces/[workspaceId]?${params.toString()}`, {
        workspaceId: deps.workspaceId(),
      }),
      {
        reset: false,
        replace: fileDetailOpen,
        state: fileDetailOpen ? page.state : { workspaceFileOpened: true },
      },
    )
  }

  function closeFile(): void {
    if (page.state.workspaceFileOpened) {
      history.back()
      return
    }
    const params = new SvelteURLSearchParams(page.url.search)
    params.delete('file')
    void goto(
      params.size === 0
        ? resolve('/(app)/workspaces/[workspaceId]', { workspaceId: deps.workspaceId() })
        : resolve(`/(app)/workspaces/[workspaceId]?${params.toString()}`, {
            workspaceId: deps.workspaceId(),
          }),
      { reset: false, replace: true },
    )
  }

  function setDetailsOpen(next: boolean): void {
    const wasOpen = detailsOpen
    detailsOpen = next
    if (!next && wasOpen && !desktop.current && workDetailOpen && !fileDetailOpen) {
      void goto(resolve('/(app)/workspaces/[workspaceId]', { workspaceId: deps.workspaceId() }), {
        reset: false,
      })
    }
  }

  function openWorkDetail(workId: string): void {
    if (!desktop.current) detailsOpen = true
    void goto(
      resolve(`/(app)/workspaces/[workspaceId]?work=${encodeURIComponent(workId)}`, {
        workspaceId: deps.workspaceId(),
      }),
      { reset: false },
    )
  }

  function requestWorkFrom(messageId: string): void {
    startFiles = []
    changePanel('work')
    startRequest = messageId
    if (!desktop.current) detailsOpen = true
  }

  function loadMoreFiles(): void {
    const last = filesPage.at(-1)
    if (last === undefined) return
    olderFiles = [
      ...olderFiles,
      ...filesPage.filter((file) => !olderFiles.some((old) => old.fileId === file.fileId)),
    ]
    filesBefore = last.fileId
  }

  function requestWorkForFile(file: WorkspaceFileView): void {
    startFiles = [file.fileId]
    startRequest = fileRequestSource(file, deps.room().messages)
  }

  return {
    get workRequests() {
      return workRequests
    },
    get desktop() {
      return desktop
    },
    get narrowViewer() {
      return narrowViewer
    },
    get worksQuery() {
      return worksQuery
    },
    get filesQuery() {
      return filesQuery
    },
    get openWorkId() {
      return openWorkId
    },
    get workDetailOpen() {
      return workDetailOpen
    },
    get openFileId() {
      return openFileId
    },
    get fileDetailOpen() {
      return fileDetailOpen
    },
    get expandedFile() {
      return expandedFile
    },
    set expandedFile(next: boolean) {
      expandedFile = next
    },
    get fileOnly() {
      return fileOnly
    },
    get works() {
      return works
    },
    get filesPage() {
      return filesPage
    },
    get files() {
      return files
    },
    get startRequest() {
      return startRequest
    },
    set startRequest(next: string | undefined) {
      startRequest = next
    },
    get startFiles() {
      return startFiles
    },
    set startFiles(next: string[]) {
      startFiles = next
    },
    get selectedFileId() {
      return selectedFileId
    },
    get selectedFileQuery() {
      return selectedFileQuery
    },
    get selectedFile() {
      return selectedFile
    },
    get panel() {
      return panel
    },
    set panel(next: string) {
      panel = next
    },
    get workPanel() {
      return workPanel
    },
    set workPanel(next: HTMLElement | null) {
      workPanel = next
    },
    get detailsOpen() {
      return detailsOpen
    },
    set detailsOpen(next: boolean) {
      detailsOpen = next
    },
    get waiting() {
      return waiting
    },
    changePanel,
    openFileFrom,
    closeFile,
    setDetailsOpen,
    openWorkDetail,
    requestWorkFrom,
    loadMoreFiles,
    requestWorkForFile,
  }
}
