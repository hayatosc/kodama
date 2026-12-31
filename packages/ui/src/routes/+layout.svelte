<script lang="ts">
  import '#app/styles/index.css'
  import { useMount } from '#shared/lib/effects/index.js'
  import fonts from '#app/styles/fonts.css?url'
  import type { LayoutProps } from './$types'

  let { children }: LayoutProps = $props()
  let fontsLoaded = $state(false)

  useMount(() => {
    delete document.documentElement.dataset.starting
    window.takeEarlyClick()?.click()
  })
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
