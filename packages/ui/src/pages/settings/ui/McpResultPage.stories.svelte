<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import McpResultPage from './McpResultPage.svelte'

  const { Story } = defineMeta({
    title: 'Screens/McpResultPage',
    component: McpResultPage,
    parameters: {
      layout: 'fullscreen',
      docs: {
        description: {
          component:
            'Fixed `/auth/mcp/result` outcome page after `/auth/mcp/callback` completes or rejects an OAuth transaction.',
        },
      },
    },
  })
</script>

<Story
  name="Completed with discovery"
  parameters={{
    kodamaPath:
      '/auth/mcp/result?outcome=completed&discovery=discovered&tx=019abf00-0000-7000-8000-000000000090&sync=synced',
  }}
/>

<Story
  name="Partial sync"
  parameters={{
    kodamaPath:
      '/auth/mcp/result?outcome=completed&discovery=discovered&tx=019abf00-0000-7000-8000-000000000090&sync=partial',
  }}
/>

<Story name="Denied" parameters={{ kodamaPath: '/auth/mcp/result?outcome=denied' }} />

<Story
  name="Reauth required"
  parameters={{ kodamaPath: '/auth/mcp/result?outcome=reauth_required' }}
/>
