<script lang="ts">
  import { Folded } from '#shared/ui/folded/index.js'

  let { text }: { text: string } = $props()
  const CLAMPED_LINES = 12
</script>

<div class="whitespace-normal">
  <Folded
    expected={text.trimEnd().split('\n').length > CLAMPED_LINES}
    class="max-h-[12lh] whitespace-pre-wrap"
    buttonClass="text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
  >
    {text}
  </Folded>
</div>
