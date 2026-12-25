<script lang="ts">
  import {
    hasIncompleteCodeFence,
    hasTable,
    parseMarkdownIntoBlocks,
  } from '#shared/lib/streamdown/blocks.js'
  import { htmlIds, markdownToHast } from '#shared/lib/streamdown/processor.js'
  import { repair, settle, type Repair } from '#shared/lib/streamdown/repair.js'
  import ProseTree from './ProseTree.svelte'

  let {
    content,
    streaming = false,
  }: {
    content: string
    streaming?: boolean
  } = $props()

  let lastRepair: Repair | undefined

  const repaired = $derived.by(() => {
    if (!streaming) {
      lastRepair = undefined
      return content
    }
    const state = repair(lastRepair, content)
    lastRepair = state
    return state.repaired
  })

  const blocks = $derived.by(() => {
    const split = parseMarkdownIntoBlocks(repaired)
    if (lastRepair?.repaired === repaired) lastRepair = settle(lastRepair, split)
    return split
  })

  const idList = $derived([...htmlIds(repaired)].join('\n'))
  const ids = $derived(new Set(idList ? idList.split('\n') : []))

  const replyId = $props.id()
  const scope = `${replyId}-`
  const last = $derived(blocks.at(-1))

  const incomplete = $derived(streaming && last !== undefined && hasIncompleteCodeFence(last))

  const caretHidden = $derived(incomplete || (streaming && last !== undefined && hasTable(last)))
</script>

{#each blocks as block, index (index)}
  {const tree = $derived(markdownToHast(block, ids, scope))}
  <ProseTree {tree} incomplete={incomplete && index === blocks.length - 1} />
{/each}
{#if streaming && blocks.length === 0}
  <span></span>
{:else if caretHidden}
  <span hidden></span>
{/if}
