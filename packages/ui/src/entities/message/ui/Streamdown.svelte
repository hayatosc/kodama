<script lang="ts">
  import {
    hasIncompleteCodeFence,
    hasTable,
    parseMarkdownIntoBlocks,
  } from '#shared/lib/streamdown/blocks.js'
  import {
    attributesOf,
    codeBlockOf,
    holdsOnlyImage,
    INCOMPLETE_LINK,
    isIncompleteImage,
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
    /** The reply's Markdown, as far as it has arrived. */
    content: string
    /** The reply is still arriving: the last block may be cut off and the caret follows it. */
    streaming?: boolean
  } = $props()

  /** The last repair, so a growing reply repairs only what follows its settled blocks. */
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

  // The IDs as one string, so the set (and every block drawn with it) changes only with them.
  const idList = $derived([...htmlIds(repaired)].join('\n'))
  const ids = $derived(new Set(idList ? idList.split('\n') : []))

  const replyId = $props.id()
  const scope = `${replyId}-`
  const last = $derived(blocks.at(-1))

  const incomplete = $derived(streaming && last !== undefined && hasIncompleteCodeFence(last))

  /** An open fence or a table at the end draws its own progress, so the caret stays away. */
  const caretHidden = $derived(incomplete || (streaming && last !== undefined && hasTable(last)))
</script>

{#snippet nodes(list: readonly (RootContent | ElementContent)[], incomplete: boolean)}
  {#each list as node, index (index)}
    {#if node.type === 'text'}
      {node.value}
    {:else if node.type === 'element'}
      {@const code = codeBlockOf(node)}
      {#if code}
        <StreamdownCode {...code} {incomplete} />
      {:else if node.tagName === 'table'}
        <ProseTable {...attributesOf(node.properties)}>
          {@render nodes(node.children, incomplete)}
        </ProseTable>
      {:else if holdsOnlyImage(node)}
        {@render nodes(node.children, incomplete)}
      {:else if isIncompleteImage(node)}
        <span data-incomplete class="inline-block h-24 w-48 rounded-lg bg-muted"></span>
      {:else if node.tagName === 'a' && node.properties['href'] === INCOMPLETE_LINK}
        <span data-slot="prose-link" data-incomplete
          >{@render nodes(node.children, incomplete)}</span
        >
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

<!--
  Markdown rendered as it streams, a port of Streamdown 2.8.1 to Svelte (shared/lib/streamdown has
  the pipeline). The reply is repaired where it was cut off (remend), split into blocks, and each
  block is parsed, sanitized, and drawn on its own, so while a reply grows only its last block is
  drawn again. Code blocks go to StreamdownCode, tables to ProseTable, and the rest are the plain
  elements Prose styles, so place it inside Prose (Message wraps its children in one). Non-fragment links open
  in a new tab; one whose URL has not arrived only looks like one. Before the first block arrives an
  empty element carries Prose's caret; while the last block is an open code fence or a table, a
  hidden last element keeps the caret away from it.
-->
{#each blocks as block, index (index)}
  {@const tree = markdownToHast(block, ids, scope)}
  {@render nodes(tree.children, incomplete && index === blocks.length - 1)}
{/each}
{#if streaming && blocks.length === 0}
  <span></span>
{:else if caretHidden}
  <span hidden></span>
{/if}
