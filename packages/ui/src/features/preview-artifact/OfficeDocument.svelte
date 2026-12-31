<script lang="ts">
  import { focusableWhileScrolling } from '#shared/lib/scroll-focus.js'
  import { cn } from '#shared/lib/utils.js'
  import * as Tabs from '#shared/ui/tabs/index.js'
  import PreviewTable from './PreviewTable.svelte'
  import type { OfficePreview } from '@kodama/agents/protocol'

  let { content }: { content: OfficePreview } = $props()
  const DEEPEST = { tag: 'h5', look: 'text-sm' }
  const HEADINGS = [
    { tag: 'h3', look: 'pt-2 text-lg' },
    { tag: 'h4', look: 'pt-2' },
  ]
  const INDENTS = ['', 'ps-6', 'ps-12', 'ps-18']
  const wide = $derived(content.kind === 'workbook')
  const tabbed = $derived(wide && content.sections.length > 1)
  const firstSheet = $derived(
    Math.max(
      0,
      content.sections.findIndex(({ hidden }) => !hidden),
    ),
  )
  let chosenSheet = $state<string>()
  const sheet = $derived(chosenSheet ?? String(firstSheet))
  const formulas = $derived(
    content.sections.some(({ rows }) => rows?.flat().some((cell) => cell.startsWith('='))),
  )
  const empty = $derived(
    content.sections.every(({ rows, blocks }) => !rows?.length && !blocks?.length),
  )
</script>

{#snippet page(sections: OfficePreview['sections'])}
  <div {@attach focusableWhileScrolling} class="min-h-0 flex-1 overflow-auto">
    <div class={cn('flex flex-col gap-8 p-5 md:p-8', !wide && 'mx-auto max-w-3xl')}>
      <p class="text-sm text-muted-foreground">
        {content.complete
          ? '文字と表だけを表示しています。見た目はダウンロードして確認できます。'
          : '先頭の部分の文字と表だけを表示しています。続きはダウンロードして確認できます。'}
        {#if formulas}「=」で始まる計算式の結果は、Excelなどで開くと表示されます。{/if}
      </p>
      {#if empty}
        <p role="status">表示できる文字がありません</p>
      {/if}
      {#each
        sections as {
          title,
          hidden,
          charts,
          rows,
          rowNumbers,
          blocks = [],
          notes,
          footnotes,
          comments = [],
          changes = [],
        }, i (i)
      }
        <section
          class={cn('flex flex-col gap-3', content.kind === 'slides' && 'rounded-xl border p-5')}
        >
          {#if title && !tabbed}
            <h3 class="font-semibold">
              {content.kind === 'slides' ? `スライド ${title}` : title}
              {#if hidden}
                <span class="text-sm font-normal text-muted-foreground">（非表示）</span>
              {/if}
            </h3>
          {/if}
          {#if charts}
            {const names = $derived(
              charts
                .filter(Boolean)
                .map((name) => `「${name}」`)
                .join(''),
            )}
            <p class="text-sm text-muted-foreground">
              グラフ{names ||
                `${charts.length}件`}は、ダウンロードしてExcelなどで開くと表示されます。
            </p>
          {/if}
          {#if rows?.length && comments.length > 0}
            <p class="text-sm text-muted-foreground">
              コメント{comments.length}件は、表の下にあります。
            </p>
          {/if}
          {#if rows?.length}
            <PreviewTable {rows} {rowNumbers} label={title} />
          {:else if rows}
            <p class="text-sm text-muted-foreground">空のシート</p>
          {/if}
          {#each blocks as block, j (j)}
            {#if typeof block === 'string'}
              <p class="leading-relaxed wrap-anywhere whitespace-pre-wrap">{block}</p>
            {:else if Array.isArray(block)}
              <div {@attach focusableWhileScrolling} class="overflow-x-auto">
                <PreviewTable rows={block} />
              </div>
            {:else if 'heading' in block}
              {const { tag, look } = $derived(HEADINGS[block.heading - 1] ?? DEEPEST)}
              <svelte:element this={tag} class={cn('font-semibold wrap-anywhere', look)}>
                {block.text}
              </svelte:element>
            {:else}
              <p
                class={cn(
                  'flex gap-2 leading-relaxed',
                  INDENTS[Math.min(block.depth, INDENTS.length - 1)],
                )}
              >
                <span class="shrink-0">{block.label}</span>
                <span class="min-w-0 wrap-anywhere">{block.text}</span>
              </p>
            {/if}
          {/each}
          {#if notes}
            <p
              class="border-t pt-3 text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground"
            >
              ノート：{notes}
            </p>
          {/if}
          {#if footnotes}
            <p
              class="border-t pt-3 text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground"
            >
              脚注：{footnotes}
            </p>
          {/if}
          {#if comments.length > 0}
            <h3 class="border-t pt-4 font-semibold">コメント（{comments.length}件）</h3>
            <ul class="flex flex-col gap-3">
              {#each comments as { author, on, text, resolved }, j (j)}
                <li class="text-sm wrap-anywhere">
                  <p class="text-muted-foreground">
                    {[author, on && `「${on}」について`].filter(Boolean).join('：')}{resolved
                      ? '（解決済み）'
                      : ''}
                  </p>
                  <p>{text}</p>
                </li>
              {/each}
            </ul>
          {/if}
          {#if changes.length > 0}
            <h3 class="border-t pt-4 font-semibold">変更履歴（{changes.length}件）</h3>
            <ul class="flex flex-col gap-2">
              {#each changes as { author, kind, text }, j (j)}
                <li class="text-sm wrap-anywhere">
                  <span class="text-muted-foreground">
                    {author}が{kind === 'inserted' ? '追加' : '削除'}：
                  </span>
                  {#if kind === 'inserted'}<ins>{text}</ins>{:else}<del>{text}</del>{/if}
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      {/each}
    </div>
  </div>
{/snippet}

{#if tabbed}
  <Tabs.Root bind:value={() => sheet, (value) => (chosenSheet = value)} class="min-h-0 flex-1">
    <Tabs.List
      aria-label="シート"
      class="mx-4 my-2 w-fit max-w-[calc(100%-2rem)] shrink-0 flex-nowrap overflow-x-auto"
    >
      {#each content.sections as { title, hidden }, i (i)}
        <Tabs.Trigger value={String(i)} class="flex-none px-3">
          {title}{hidden ? '（非表示）' : ''}
        </Tabs.Trigger>
      {/each}
    </Tabs.List>
    {#key sheet}
      <Tabs.Content value={sheet} class="min-h-0 flex-1 gap-0 pt-0">
        {@render page(content.sections.slice(Number(sheet), Number(sheet) + 1))}
      </Tabs.Content>
    {/key}
  </Tabs.Root>
{:else}
  {@render page(content.sections)}
{/if}
