<script lang="ts">
  import {
    attributesOf,
    codeBlockOf,
    INCOMPLETE_LINK,
    VOID_ELEMENTS,
  } from '#shared/lib/streamdown/hast.js'
  import ProseTable from './ProseTable.svelte'
  import StreamdownCode from './StreamdownCode.svelte'
  import type { ElementContent, Root, RootContent } from 'hast'

  let { tree, incomplete = false }: { tree: Root; incomplete?: boolean } = $props()
</script>

{#snippet nodes(list: readonly (RootContent | ElementContent)[])}
  {#each list as node, index (index)}
    {#if node.type === 'text'}
      {node.value}
    {:else if node.type === 'element'}
      {const code = $derived(codeBlockOf(node))}
      {#if code}
        <StreamdownCode {...code} {incomplete} />
      {:else if node.tagName === 'table'}
        <ProseTable {...attributesOf(node.properties)}>
          {@render nodes(node.children)}
        </ProseTable>
      {:else if node.tagName === 'a' && node.properties['href'] === INCOMPLETE_LINK}
        <span data-slot="prose-link" data-incomplete>
          {@render nodes(node.children)}
        </span>
      {:else if node.tagName === 'a'}
        <a {...attributesOf(node.properties)} rel="noreferrer">
          {@render nodes(node.children)}
        </a>
      {:else if VOID_ELEMENTS.has(node.tagName)}
        <svelte:element this={node.tagName} {...attributesOf(node.properties)} />
      {:else}
        <svelte:element this={node.tagName} {...attributesOf(node.properties)}>
          {@render nodes(node.children)}
        </svelte:element>
      {/if}
    {/if}
  {/each}
{/snippet}

{@render nodes(tree.children)}
