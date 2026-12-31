<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import Root from './Table.svelte'
  import Body from './TableBody.svelte'
  import Head from './TableHead.svelte'
  import Header from './TableHeader.svelte'
  import Row from './TableRow.svelte'
  import type { Snippet } from 'svelte'

  let {
    label,
    columns,
    busy,
    children,
  }: {
    label: string
    columns: readonly (string | { label: string; class: string })[]
    busy?: boolean
    children: Snippet
  } = $props()
</script>

<div class="-mx-2">
  <Root {label} aria-busy={busy} class="table-fixed @max-2xl:block">
    <Header class="@max-2xl:sr-only">
      <Row>
        {#each columns as column (typeof column === 'string' ? column : column.label)}
          <Head
            class={cn(
              'px-2 py-2 wrap-anywhere whitespace-normal',
              typeof column === 'string' ? undefined : column.class,
            )}
          >
            {typeof column === 'string' ? column : column.label}
          </Head>
        {/each}
      </Row>
    </Header>
    <Body class="@max-2xl:flex @max-2xl:flex-col">
      {@render children()}
    </Body>
  </Root>
</div>
