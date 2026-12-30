<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { fn } from 'storybook/test'
  import ArtifactCard from './ArtifactCard.svelte'

  const { Story } = defineMeta({ title: 'Entities/Artifact card', component: ArtifactCard })
  const file = {
    artifactId: '01915945-42bc-7579-a70c-566f8273dabe',
    filename: '売上レポート.html',
    mediaType: 'text/html',
    size: 24576,
    createdAt: 0,
    expiresAt: 4102444800000,
  }
</script>

<Story
  name="HTML"
  args={{ file, format: 'HTML', ondownload: fn(), onpreview: fn(), notice: '', downloading: false }}
/>
<Story
  name="Calendar"
  args={{
    file: { ...file, filename: '歯医者_2027-01-05.ics', mediaType: 'text/calendar', size: 358 },
    format: 'テキスト',
    ondownload: fn(),
    onpreview: fn(),
    notice: '',
    downloading: false,
  }}
/>
<Story
  name="Download only"
  args={{
    file: { ...file, filename: '集計データ.zip', mediaType: 'application/zip' },
    format: undefined,
    ondownload: fn(),
    onpreview: undefined,
    notice: '',
    downloading: false,
  }}
/>
