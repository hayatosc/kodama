<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent, waitFor } from 'storybook/test'
  import { clearToasts, listToasts } from '#shared/ui/toast/index.js'
  import { uploadWorkspaceFile } from '#testing/workspace-remote.js'
  import FilePanel from './FilePanel.svelte'

  const { Story } = defineMeta({
    title: 'Kodama/FilePanel',
    component: FilePanel,
    tags: ['autodocs'],
  })

  let upload = Promise.withResolvers<never>()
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
