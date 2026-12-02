<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    streaming = false,
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
    /** While the reply is still arriving, a blinking caret follows the last block. */
    streaming?: boolean
  } = $props()
</script>

<!--
  The look of Markdown rendered in an agent's reply. It only styles
  what it is given, block elements as Markdown renders them; Streamdown turns a reply's Markdown
  into them. Long URLs and code break where they must, so a reply never widens a
  phone screen. Wrap a code block in ProseCodeBlock and a table in ProseTable. The elements are
  not Prose's own, so they cannot carry classes: the scoped style below styles them directly
  without @apply.
-->
<div
  bind:this={ref}
  data-slot="prose"
  data-streaming={streaming || undefined}
  class={cn('prose text-base leading-7 wrap-anywhere', className)}
  {...restProps}
>
  {@render children?.()}
</div>

<style>
  .prose :global(:where(h1, h2, h3, h4, p, ul, ol, blockquote, figure, table, hr)) {
    margin-block: 0;
  }

  /*
   * The rhythm between blocks. Text follows text 8px apart. Code blocks, quotes, tables, and
   * rules stand apart from the text, 16px on each side. A heading opens a section: 24px (h1 to h3)
   * or 16px (h4) from what comes before, and 4px above its own text (8px above a boxed block), so
   * it reads with what follows. The selectors are in :where() so the rules weigh the same and the
   * later one wins.
   */
  .prose > :global(:where(* + *)) {
    margin-block-start: var(--spacing-2);
  }

  .prose > :global(:where(* + :is(figure, blockquote, [data-slot='prose-table'], hr))),
  .prose > :global(:where(:is(figure, blockquote, [data-slot='prose-table'], hr) + *)) {
    margin-block-start: var(--spacing-4);
  }

  .prose > :global(:where(* + :is(h1, h2, h3))) {
    margin-block-start: var(--spacing-6);
  }

  .prose > :global(:where(* + h4)) {
    margin-block-start: var(--spacing-4);
  }

  .prose > :global(:where(:is(h1, h2, h3, h4) + *)) {
    margin-block-start: var(--spacing-1);
  }

  .prose
    > :global(
      :where(:is(h1, h2, h3, h4) + :is(figure, blockquote, [data-slot='prose-table'], hr))
    ) {
    margin-block-start: var(--spacing-2);
  }

  /* h1 and h2 look like h3. */
  .prose :global(:is(h1, h2, h3)) {
    font-size: 18px;
    font-weight: 600;
    line-height: 28px;
  }

  .prose :global(h4) {
    font-size: 16px;
    font-weight: 600;
    line-height: 28px;
  }

  .prose :global(:is(ul, ol)) {
    padding-inline-start: 20px;
  }

  .prose :global(ul) {
    list-style: disc;
  }

  .prose :global(ol) {
    list-style: decimal;
  }

  .prose :global(li + li) {
    margin-block-start: var(--spacing-1);
  }

  .prose :global(strong) {
    font-weight: 600;
  }

  /* A link whose URL is still arriving (Streamdown's prose-link) looks like one already. */
  .prose :global(:is(a, [data-slot='prose-link'])) {
    color: var(--live);
    text-decoration: underline;
    text-decoration-thickness: 1px;
    text-underline-offset: 2px;
  }

  .prose :global(:not(pre) > code) {
    padding-inline: var(--spacing-1);
    border-radius: var(--radius-sm);
    background: var(--accent);
    font-family: var(--font-mono);
    font-size: 14px;
    line-height: 28px;
  }

  /* A GFM task list: the checkbox stands in for the bullet. */
  .prose :global(.contains-task-list) {
    padding-inline-start: 0;
    list-style: none;
  }

  .prose :global(.task-list-item input) {
    margin-inline-end: var(--spacing-2);
    vertical-align: -1px;
  }

  .prose :global(img) {
    max-inline-size: 100%;
    border-radius: var(--radius-lg);
  }

  .prose :global(blockquote) {
    padding-inline-start: var(--spacing-3);
    border-inline-start: 2px solid var(--input);
    color: var(--muted-foreground);
  }

  .prose :global(table) {
    inline-size: 100%;
    border-collapse: collapse;
    font-size: 14px;
    line-height: 20px;
  }

  .prose :global(th) {
    font-weight: 400;
    text-align: start;
    color: var(--muted-foreground);
  }

  .prose :global(:is(th, td)) {
    padding: 6px 8px;
    border-block-end: 1px solid var(--border);
  }

  .prose :global(hr) {
    border: 0;
    border-block-start: 1px solid var(--border);
  }

  /* The caret is generated content with no text, so screen readers pass over it. */
  .prose[data-streaming] > :global(:last-child)::after {
    content: '';
    display: inline-block;
    inline-size: 7px;
    block-size: 15px;
    margin-inline-start: 2px;
    transform: translateY(2px);
    background: var(--foreground);
  }

  @media (prefers-reduced-motion: no-preference) {
    .prose[data-streaming] > :global(:last-child)::after {
      animation: var(--animate-caret);
    }
  }

  @media (forced-colors: active) {
    .prose[data-streaming] > :global(:last-child)::after {
      background: CanvasText;
    }
  }
</style>
