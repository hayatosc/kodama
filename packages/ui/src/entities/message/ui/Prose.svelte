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
    streaming?: boolean
  } = $props()
</script>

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

  .prose :global(:is(h1, h2, h3)) {
    font-size: 1.125rem;
    font-weight: 600;
    line-height: 1.75rem;
  }

  .prose :global(h4) {
    font-size: 1rem;
    font-weight: 600;
    line-height: 1.75rem;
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
    font-size: 0.875rem;
    line-height: 1.75rem;
  }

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
    font-size: 0.875rem;
    line-height: 1.25rem;
  }

  .prose :global(th) {
    font-weight: 400;
    color: var(--muted-foreground);
  }

  .prose :global(th[align='right']) {
    text-align: right;
  }

  .prose :global(th[align='center']) {
    text-align: center;
  }

  .prose :global(:is(th, td)) {
    padding: 6px 8px;
    border-block-end: 1px solid var(--border);
  }

  .prose :global(hr) {
    border: 0;
    border-block-start: 1px solid var(--border);
  }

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
