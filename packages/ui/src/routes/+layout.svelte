<script lang="ts">
  import '#app/styles/index.css'
  import fonts from '#app/styles/fonts.css?url'
  import type { LayoutProps } from './$types'

  let { children }: LayoutProps = $props()
</script>

{@render children()}
<link rel="stylesheet" href={fonts} />
