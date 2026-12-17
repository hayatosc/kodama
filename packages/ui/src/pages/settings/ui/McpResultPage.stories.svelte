<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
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
    sveltekit_experimental: {
      state: {
        page: {
          url: new URL(
            '/auth/mcp/result?outcome=completed&discovery=discovered&tx=019abf00-0000-7000-8000-000000000090&sync=synced',
            location.href,
          ),
        },
      },
    },
  }}
/>

<Story
  name="Partial sync"
  parameters={{
    sveltekit_experimental: {
      state: {
        page: {
          url: new URL(
            '/auth/mcp/result?outcome=completed&discovery=discovered&tx=019abf00-0000-7000-8000-000000000090&sync=partial',
            location.href,
          ),
        },
      },
    },
  }}
/>

<Story
  name="Denied"
  parameters={{
    sveltekit_experimental: {
      state: {
        page: {
          url: new URL('/auth/mcp/result?outcome=denied', location.href),
        },
      },
    },
  }}
/>

<Story
  name="Reauth required"
  parameters={{
    sveltekit_experimental: {
      state: {
        page: {
          url: new URL('/auth/mcp/result?outcome=reauth_required', location.href),
        },
      },
    },
  }}
/>
