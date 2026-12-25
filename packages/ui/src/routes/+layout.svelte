<script lang="ts">
  import '#app/styles/index.css'
  import fonts from '#app/styles/fonts.css?url'
  import type { LayoutProps } from './$types'

  let { children }: LayoutProps = $props()
  let fontsLoaded = $state(false)
</script>

<svelte:head>
  <link
    rel="stylesheet"
    href={fonts}
    media={fontsLoaded ? 'all' : 'print'}
    onload={() => (fontsLoaded = true)}
  />
</svelte:head>

{@render children()}
