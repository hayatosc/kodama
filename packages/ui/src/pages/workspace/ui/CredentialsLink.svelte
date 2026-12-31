<script lang="ts">
  import { resolve } from '$app/paths'
  import { isCredentialFailure } from '#shared/api/failure.js'
  import { settingsHash } from '#shared/config/settings-route.js'
  import { buttonVariants } from '#shared/ui/button/index.js'

  let { failure }: { failure: string | undefined } = $props()
</script>

{#if failure !== undefined && isCredentialFailure(failure)}
  <a
    href={resolve(settingsHash({ section: 'credentials' }))}
    class={buttonVariants({ variant: 'secondary', size: 'sm' })}
  >
    認証情報を開く
  </a>
{/if}
