<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent, waitFor } from 'storybook/test'
  import { on } from 'svelte/events'
  import { clearToasts, listToasts } from '#shared/ui/toast/index.js'
  import { uploadedFile, uploadWorkspaceFile } from '#testing/workspace-remote.js'
  import FilePanel from './FilePanel.svelte'
  import type { UploadOptions } from '#shared/api/upload.js'

  const { Story } = defineMeta({
    title: 'Kodama/FilePanel',
    component: FilePanel,
    tags: ['autodocs'],
  })

  let upload = Promise.withResolvers<never>()
  const panel = {
    workspaceId: '019abf00-0000-7000-8000-000000000010',
    files: [],
    agents: [],
    members: [],
    onrefresh: async () => undefined,
    listState: 'ready' as const,
    onselect: () => undefined,
  }
  function untilAborted(_file: unknown, options?: UploadOptions): Promise<never> {
    const { promise, reject } = Promise.withResolvers<never>()
    options?.onprogress?.(0.5)
    if (options?.signal) on(options.signal, 'abort', () => reject(new Error('aborted')))
    return promise
  }
</script>

<script lang="ts">
  const workspaceId = '019abf00-0000-7000-8000-000000000010'
  let shown = $state(true)
</script>

<Story
  name="閉じたあとに失敗したアップロードも知らせる"
  asChild
  beforeEach={() => {
    shown = true
    clearToasts()
    upload = Promise.withResolvers()
    uploadWorkspaceFile.mockReset()
    uploadWorkspaceFile.mockReturnValue(upload.promise)
    return () => {
      clearToasts()
      uploadWorkspaceFile.mockReset()
    }
  }}
  play={async ({ canvas }) => {
    await userEvent.upload(
      canvas.getByLabelText('ファイルをアップロード'),
      new File(['a'], '議事録.txt', { type: 'text/plain' }),
    )
    await waitFor(() => expect(uploadWorkspaceFile).toHaveBeenCalled())
    await userEvent.click(canvas.getByRole('button', { name: '閉じる' }))
    await expect(canvas.queryByLabelText('ファイルをアップロード')).toBeNull()
    upload.reject(new Error('unavailable'))
    await waitFor(() =>
      expect(listToasts().map((item) => item.title)).toEqual([
        '議事録.txtをアップロードできませんでした',
      ]),
    )
  }}
>
  <button type="button" onclick={() => (shown = false)}>閉じる</button>
  {#if shown}
    <FilePanel
      {workspaceId}
      files={[]}
      agents={[]}
      members={[]}
      onrefresh={async () => undefined}
      listState="ready"
      onselect={() => undefined}
    />
  {/if}
</Story>

<Story
  name="複数のファイルは1件失敗しても残りを送る"
  args={panel}
  beforeEach={() => {
    uploadWorkspaceFile.mockReset()
    uploadWorkspaceFile.mockRejectedValueOnce(new Error('file_too_large'))
    uploadWorkspaceFile.mockResolvedValue(uploadedFile)
    return () => uploadWorkspaceFile.mockReset()
  }}
  play={async ({ canvas }) => {
    await userEvent.upload(canvas.getByLabelText('ファイルをアップロード'), [
      new File(['a'], '録画.mp4', { type: 'video/mp4' }),
      new File(['b'], '議事録.txt', { type: 'text/plain' }),
    ])
    await waitFor(() => expect(uploadWorkspaceFile).toHaveBeenCalledTimes(2))
    const alert = await canvas.findByRole('alert')
    await expect(alert).toHaveTextContent('録画.mp4をアップロードできませんでした')
    await expect(alert).not.toHaveTextContent('議事録.txt')
  }}
/>

<Story
  name="アップロードを途中でやめる"
  args={panel}
  beforeEach={() => {
    uploadWorkspaceFile.mockReset()
    uploadWorkspaceFile.mockImplementation(untilAborted)
    return () => uploadWorkspaceFile.mockReset()
  }}
  play={async ({ canvas }) => {
    await userEvent.upload(canvas.getByLabelText('ファイルをアップロード'), [
      new File(['a'], '一.txt', { type: 'text/plain' }),
      new File(['b'], '二.txt', { type: 'text/plain' }),
    ])
    await expect(await canvas.findByText('25%')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'やめる' }))
    await waitFor(() => expect(canvas.queryByText('アップロード中')).toBeNull())
    await expect(uploadWorkspaceFile).toHaveBeenCalledOnce()
    await expect(canvas.queryByRole('alert')).toBeNull()
    await expect(canvas.getByLabelText('ファイルをアップロード')).toBeEnabled()
  }}
/>
