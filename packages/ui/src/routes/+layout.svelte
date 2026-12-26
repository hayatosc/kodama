<script lang="ts">
  import '#app/styles/index.css'
  import { sendButtonCommands } from '#shared/lib/button-commands.js'
  import { useMount } from '#shared/lib/effects/index.js'
  import fonts from '#app/styles/fonts.css?url'
  import type { LayoutProps } from './$types'

  let { children }: LayoutProps = $props()
  let fontsLoaded = $state(false)

  useMount(() => {
    const stopCommands = sendButtonCommands()
    delete document.documentElement.dataset.starting
    window.takeEarlyClick()?.click()
    return stopCommands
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
