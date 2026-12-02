<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import Message from './Message.svelte'
  import Prose from './Prose.svelte'
  import Streamdown from './Streamdown.svelte'

  const { Story } = defineMeta({
    title: 'Kodama/Streamdown',
    component: Streamdown,
    tags: ['autodocs'],
    parameters: {
      docs: {
        description: {
          component:
            'A reply’s Markdown rendered as it streams, a port of Streamdown 2.8.1 to Svelte. The text is repaired where it was cut off (remend), split into blocks so only the last one is drawn again as it grows, parsed with GFM (tables, task lists, strikethrough, autolinks, footnotes), and sanitized with GitHub’s schema, raw HTML included. Code blocks are highlighted by Shiki, loaded only when the first one appears and drawn in the design’s colors. It renders into the elements Prose styles, so it sits inside a Message or a Prose.',
        },
      },
    },
  })

  /** A reply using every element Streamdown draws. */
  const reply = [
    '### アラームの基本',
    '',
    'Durable Objects には **1 オブジェクトにつき 1 つ**のアラームを設定できます。[公式ドキュメント](https://developers.cloudflare.com/durable-objects/api/alarms/)に詳しい説明があります。',
    '',
    '- `setAlarm()` で次の時刻を上書きする',
    '- 失敗すると指数バックオフで再実行される',
    '',
    '#### 設定の例',
    '',
    '```ts',
    'export class Agent extends DurableObject {',
    '  async alarm() {',
    '    // Pick up the run where it stopped, then check again in a minute.',
    "    await this.resume('interrupted')",
    '    await this.ctx.storage.setAlarm(Date.now() + 60_000)',
    '  }',
    '}',
    '```',
    '',
    '> アラームは少なくとも 1 回実行されます。ちょうど 1 回ではありません。',
    '',
    '| 項目 | 値 |',
    '| --- | --- |',
    '| 再試行 | 最大 6 回 |',
    '| 初回の待ち | 2 秒 |',
    '',
    '- [x] 骨組みを作る',
    '- [ ] 変更履歴と突き合わせる',
    '',
    '止めるには <kbd>Ctrl</kbd> + <kbd>C</kbd>、詳しくは ~~README~~ https://developers.cloudflare.com を見てください。',
  ].join('\n')

  /** Raw HTML with a script, a handler, and a javascript: link, which sanitizing removes. */
  // The tag name is apart so this file's own script element does not end at it.
  const script = 'script'
  const unsafe = [
    '<details><summary>詳細</summary>',
    '',
    '押すのは <kbd onclick="alert(1)">Enter</kbd>',
    '',
    '</details>',
    '',
    `<${script}>alert(1)</${script}>`,
    '',
    '[危ないリンク](javascript:alert(1))',
  ].join('\n')

  /** Text cut off mid-stream, each shown as written and as Streamdown draws it. */
  const cutOff = [
    { label: '閉じていない太字', text: 'アラームは **1 オブジェクトにつき' },
    { label: '閉じていないコード', text: '`setAlarm(' },
    { label: 'URL が届いていないリンク', text: '詳しくは[公式ドキュメント](https://developers.cl' },
    {
      label: '開いたままのフェンス',
      text: '```ts\nawait ctx.storage.setAlarm(Date.now() + 60_000',
    },
    { label: '書きかけの表', text: '| 項目 | 値 |\n| --- | --- |\n| 再試行 | 最大' },
  ]
</script>

<script lang="ts">
  let streamed = $state('')
  let streaming = $state(false)

  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  /**
   * Streams the reply a few characters at a time, as `message_update` deltas arrive, then shows it
   * finished for a moment and starts over. Under reduced motion it shows the finished reply.
   */
  function play(): () => void {
    let stopped = false
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      streamed = reply
      return () => {}
    }
    void (async () => {
      while (!stopped) {
        streamed = ''
        streaming = true
        const chars = Array.from(reply)
        for (let end = 0; end < chars.length && !stopped; end += 3) {
          streamed = chars.slice(0, end + 3).join('')
          await wait(40)
        }
        streaming = false
        await wait(3000)
      }
    })()
    return () => {
      stopped = true
    }
  }
</script>

<Story name="Default" asChild>
  <Message role="assistant"><Streamdown content={reply} /></Message>
</Story>

<Story
  asChild
  name="Streaming"
  parameters={{
    docs: {
      description: {
        story:
          'The same reply arriving a few characters at a time, then starting over. Marks cut off at the end render as they will once complete, the code is highlighted line by line while its fence is open, and the caret follows the last block except after an open fence or a table.',
      },
    },
  }}
>
  <div {@attach play}>
    <Message role="assistant" {streaming}><Streamdown content={streamed} {streaming} /></Message>
  </div>
</Story>

<Story
  asChild
  name="Cut off mid-stream"
  parameters={{
    docs: {
      description: {
        story:
          'Text as the stream cut it, beside what Streamdown draws: remend closes the open bold and code, a link whose URL has not arrived only looks like a link, an open fence is a code block already, and a table shows the rows so far.',
      },
    },
  }}
>
  <dl class="grid max-w-message gap-4">
    {#each cutOff as sample (sample.label)}
      <div class="grid gap-1.5">
        <dt class="text-xs text-muted-foreground">{sample.label}</dt>
        <dd class="grid gap-2">
          <pre class="mono-xs m-0 whitespace-pre-wrap text-muted-foreground">{sample.text}</pre>
          <Prose streaming><Streamdown content={sample.text} streaming /></Prose>
        </dd>
      </div>
    {/each}
  </dl>
</Story>

<Story
  asChild
  name="Sanitized HTML"
  parameters={{
    docs: {
      description: {
        story:
          'Raw HTML in a reply is parsed and sanitized: <kbd> and <details> stay, while the script, the onclick handler, and the javascript: link are removed.',
      },
    },
  }}
>
  <Message role="assistant">
    <Streamdown content={unsafe} />
  </Message>
</Story>
