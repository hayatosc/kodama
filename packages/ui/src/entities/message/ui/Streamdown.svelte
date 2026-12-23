<script lang="ts">
  import {
    hasIncompleteCodeFence,
    hasTable,
    parseMarkdownIntoBlocks,
  } from '#shared/lib/streamdown/blocks.js'
  import {
    attributesOf,
    codeBlockOf,
    INCOMPLETE_LINK,
    VOID_ELEMENTS,
  } from '#shared/lib/streamdown/hast.js'
  import { htmlIds, markdownToHast } from '#shared/lib/streamdown/processor.js'
  import { repair, settle, type Repair } from '#shared/lib/streamdown/repair.js'
  import ProseTable from './ProseTable.svelte'
  import StreamdownCode from './StreamdownCode.svelte'
  import type { ElementContent, RootContent } from 'hast'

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

{#snippet nodes(list: readonly (RootContent | ElementContent)[], incomplete: boolean)}
  {#each list as node, index (index)}
    {#if node.type === 'text'}
      {node.value}
    {:else if node.type === 'element'}
      {const code = $derived(codeBlockOf(node))}
      {#if code}
        <StreamdownCode {...code} {incomplete} />
      {:else if node.tagName === 'table'}
        <ProseTable {...attributesOf(node.properties)}>
          {@render nodes(node.children, incomplete)}
        </ProseTable>
      {:else if node.tagName === 'a' && node.properties['href'] === INCOMPLETE_LINK}
        <span data-slot="prose-link" data-incomplete>
          {@render nodes(node.children, incomplete)}
        </span>
      {:else if node.tagName === 'a'}
        <a {...attributesOf(node.properties)} rel="noreferrer">
          {@render nodes(node.children, incomplete)}
        </a>
      {:else if VOID_ELEMENTS.has(node.tagName)}
        <svelte:element this={node.tagName} {...attributesOf(node.properties)} />
      {:else}
        <svelte:element this={node.tagName} {...attributesOf(node.properties)}>
          {@render nodes(node.children, incomplete)}
        </svelte:element>
      {/if}
    {/if}
  {/each}
{/snippet}

{#each blocks as block, index (index)}
  {const tree = $derived(markdownToHast(block, ids, scope))}
  {@render nodes(tree.children, incomplete && index === blocks.length - 1)}
{/each}
{#if streaming && blocks.length === 0}
  <span></span>
{:else if caretHidden}
  <span hidden></span>
{/if}
