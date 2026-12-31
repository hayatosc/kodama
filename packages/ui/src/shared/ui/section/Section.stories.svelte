<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import * as Section from './index.js'
  import SectionRoot from './Section.svelte'

  const { Story } = defineMeta({
    title: 'Primitives/Section',
    component: SectionRoot,
    tags: ['autodocs'],
    parameters: {
      docs: {
        description: {
          component:
            'One part of a settings page, with **Header** (a **Title** and an optional **Description**) and **Content**. It draws no box; the space around it sets it apart. **Title** takes the heading `level` that fits the page (h3 by default). The section is a size container, so its parts can adapt to its own width.',
        },
      },
    },
  })
</script>

<Story name="Default" asChild>
  <Section.Root class="w-80 max-w-full">
    <Section.Content>今週の会話は 128 件です</Section.Content>
  </Section.Root>
</Story>

<Story name="Usage summary" asChild>
  <Section.Root class="w-80 max-w-full">
    <Section.Header>
      <Section.Title>今週の利用状況</Section.Title>
      <Section.Description>11/4〜11/10</Section.Description>
    </Section.Header>
    <Section.Content>
      <p class="text-2xl font-semibold tabular-nums">128,400 トークン</p>
      <p class="text-muted-foreground">先週より 12% 少なくなっています</p>
    </Section.Content>
  </Section.Root>
</Story>
