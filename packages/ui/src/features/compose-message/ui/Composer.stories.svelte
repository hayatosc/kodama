<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent, waitFor } from 'storybook/test'
  import { Message } from '#entities/message/index.js'
  import Composer from './Composer.svelte'

  const noop = () => {}
  const resume = fn(async () => {})

  const { Story } = defineMeta({
    title: 'Kodama/Composer',
    component: Composer,
    tags: ['autodocs'],
    args: {
      agentName: 'assistant',
      running: false,
      queue: [],
      mobile: false,
      onsend: noop,
      onqueue: noop,
      oncancel: noop,
    },
    argTypes: {
      running: { control: 'boolean' },
      mobile: { control: 'boolean' },
    },
    parameters: {
      layout: 'padded',
      docs: {
        description: {
          component:
            "The pill-shaped input floating at the bottom of a conversation, centered in its 720px column. On desktop Enter sends and Shift+Enter breaks the line. Touch keyboards insert a newline with Enter. Tap the arrow to send or use Ctrl+Enter or Command+Enter. The input grows with its lines. While the agent runs, stop remains available alongside send, which steers the run (`whenBusy: 'steer'`). Typing during a run opens a sheet above the input offering Tab to send the message to wait behind the run instead (`whenBusy: 'followUp'`); the sheet lists what the agent holds there, with the mode of each admitted input. A queued message cannot be taken back alone: stop (`cancel`) ends the run and withdraws them all. Touch devices and narrow layouts show a 「キューに追加」 button.",
        },
      },
    },
  })
</script>

<script lang="ts">
  import type { QueuedMessage } from '../model/queue.js'

  type Entry = { id: number; role: 'user' | 'assistant' | 'thinking'; text: string }

  let nextId = 2
  let nextSubmission = 1
  let log: Entry[] = $state([
    { id: 0, role: 'user', text: 'Durable Objects のアラームについてまとめて' },
    { id: 1, role: 'assistant', text: '了解しました。' },
  ])
  let running = $state(false)
  let queue: QueuedMessage[] = $state([])
  let timer: ReturnType<typeof setTimeout> | undefined

  function run(text: string): void {
    log = log.filter((entry) => entry.role !== 'thinking')
    log.push(
      { id: nextId++, role: 'user', text },
      { id: nextId++, role: 'thinking', text: '考えています' },
    )
    running = true
    clearTimeout(timer)
    timer = setTimeout(finish, 2600)
  }

  function send(text: string): void {
    if (!running) return run(text)
    log.splice(log.length - 1, 0, { id: nextId++, role: 'user', text })
  }

  function finish(): void {
    log = log.filter((entry) => entry.role !== 'thinking')
    log.push({ id: nextId++, role: 'assistant', text: '了解しました。' })
    running = false
    const next = queue.shift()
    if (next !== undefined) timer = setTimeout(() => run(next.text), 400)
  }

  function cancel(): void {
    clearTimeout(timer)
    log = log.filter((entry) => entry.role !== 'thinking')
    running = false
    queue = []
  }
</script>

<Story name="Default" />

<Story
  name="Stop with a draft"
  tags={['!dev', '!autodocs']}
  args={{
    running: true,
    oncancel: fn(),
    queue: [
      { submissionId: 1, mode: 'followUp', text: 'later' },
      { submissionId: 2, mode: 'steer', text: 'sooner' },
    ],
  }}
  play={async ({ canvas, args }) => {
    const input = canvas.getByRole('textbox')
    await userEvent.click(input)
    await userEvent.tab()
    await expect(canvas.getByRole('button', { name: '停止' })).toHaveFocus()
    await userEvent.tab({ shift: true })
    await expect(input).toHaveFocus()
    await userEvent.type(input, 'retain this draft')
    const event = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    input.dispatchEvent(event)
    await expect(event.defaultPrevented).toBe(false)
    await expect(canvas.getByRole('button', { name: '送信' })).toBeEnabled()
    await expect(canvas.getByText('1')).toBeVisible()
    await expect(canvas.getByText('割り込み')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '停止' }))
    await expect(args.oncancel).toHaveBeenCalledOnce()
    await expect(input).toHaveValue('retain this draft')
  }}
/>

<Story
  name="Drop a file"
  play={async ({ canvas }) => {
    const data = new DataTransfer()
    data.items.add(new File(['report'], '週次レポート.txt', { type: 'text/plain' }))
    const drag = (type: string) =>
      document.body.dispatchEvent(
        new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }),
      )
    drag('dragover')
    await expect(canvas.findByPlaceholderText('ここにドロップして添付')).resolves.toBeVisible()
    drag('drop')
    await expect(canvas.findByText('週次レポート.txt')).resolves.toBeVisible()
  }}
/>

<Story
  name="Long queue"
  args={{
    running: true,
    queue: Array.from({ length: 32 }, (_, i) => ({
      submissionId: i + 1,
      mode: 'followUp' as const,
      text: `待機中 ${i + 1}`,
    })),
  }}
/>

<Story
  asChild
  name="States"
  parameters={{
    docs: {
      description: {
        story:
          'Idle with nothing typed (send is disabled); running with nothing typed (stop); typing during a run (the sheet offers Tab); and two messages the agent holds until the run ends.',
      },
    },
  }}
>
  <div class="flex flex-col gap-8 py-4">
    <Composer agentName="assistant" onsend={noop} onqueue={noop} oncancel={noop} />
    <Composer agentName="assistant" running onsend={noop} onqueue={noop} oncancel={noop} />
    <Composer
      agentName="assistant"
      running
      value="出典のURLも添えて"
      onsend={noop}
      onqueue={noop}
      oncancel={noop}
    />
    <Composer
      agentName="assistant"
      running
      queue={[
        { submissionId: 3, mode: 'followUp', text: '出典のURLも添えて' },
        { submissionId: 4, mode: 'steer', text: '最後に3行で要約して' },
      ]}
      onsend={noop}
      onqueue={noop}
      oncancel={noop}
    />
  </div>
</Story>

<Story
  asChild
  name="Unavailable"
  parameters={{
    docs: {
      description: {
        story:
          'An agent that takes no messages now, such as a paused, archived, or dedicated one: the sheet says why and, where it can be undone, offers to, also over a draft typed before the agent stopped taking messages, and the conversation above stays readable.',
      },
    },
  }}
  play={async ({ canvas }) => {
    resume.mockClear()
    await userEvent.click(canvas.getByRole('button', { name: '再開' }))
    await expect(resume).toHaveBeenCalledOnce()
  }}
>
  <div class="flex flex-col gap-8 py-4">
    <Composer
      agentName="research"
      unavailable="一時停止中のため送信できません"
      recovery={{ label: '再開', run: resume }}
      onsend={noop}
      onqueue={noop}
      oncancel={noop}
    />
    <Composer
      agentName="memory"
      unavailable="このエージェントにはメッセージを送信できません"
      onsend={noop}
      onqueue={noop}
      oncancel={noop}
    />
    <Composer
      agentName="research"
      value="続きをお願いします"
      unavailable="アーカイブ済みのため送信できません"
      recovery={{ label: '復元', run: resume }}
      onsend={noop}
      onqueue={noop}
      oncancel={noop}
    />
  </div>
</Story>

<Story
  asChild
  name="Failed sends"
  parameters={{
    docs: {
      description: {
        story:
          'Sends that failed, so whether the agent took them is unknown. 再送 sends each again as the same message, which the agent takes at most once; 破棄 drops it. Text typed again in the input is a new message.',
      },
    },
  }}
>
  <div class="py-4">
    <Composer
      agentName="assistant"
      failed={[
        {
          id: 'a',
          text: 'Durable Objects のアラームについてまとめて',
          sending: false,
          failure: 'サーバーに接続できません。通信状態を確認してから、もう一度お試しください。',
        },
        { id: 'b', text: '出典のURLも添えて', sending: true, failure: '表示されない理由' },
      ]}
      onretry={noop}
      ondiscard={noop}
      onsend={noop}
      onqueue={noop}
      oncancel={noop}
    />
  </div>
</Story>

<Story
  asChild
  name="Failed sends while paused"
  parameters={{
    docs: {
      description: {
        story:
          'A failed send kept after the agent stopped taking messages. 再送 waits like the send button, since the agent would refuse it; 破棄 still drops it.',
      },
    },
  }}
>
  <div class="py-4">
    <Composer
      agentName="assistant"
      unavailable="一時停止中のため送信できません"
      failed={[{ id: 'a', text: 'Durable Objects のアラームについてまとめて', sending: false }]}
      onretry={noop}
      ondiscard={noop}
      onsend={noop}
      onqueue={noop}
      oncancel={noop}
    />
  </div>
</Story>

<Story
  asChild
  name="Unsent while drafting"
  play={async ({ canvas }) => {
    const message = canvas.getByText('Durable Objects のアラームについてまとめて')
    await expect(message.clientWidth).toBeGreaterThan(140)
    await expect(canvas.getByRole('button', { name: '入力欄に戻す' })).toBeDisabled()
  }}
  parameters={{
    docs: {
      description: {
        story:
          'A message stopped before it was sent, because its settings were not saved or applied, while the operator had started another draft. The agent never received it, so 送る sends it as a new message; 入力欄に戻す waits for an empty input so the draft is not replaced; 破棄 drops it.',
      },
    },
  }}
>
  <div class="py-4">
    <Composer
      agentName="assistant"
      value="次はR2のライフサイクルも"
      unsent={[{ id: 'a', text: 'Durable Objects のアラームについてまとめて' }]}
      onsendunsent={noop}
      onrestoreunsent={noop}
      ondropunsent={noop}
      onsend={noop}
      onqueue={noop}
      oncancel={noop}
    />
  </div>
</Story>

<Story
  asChild
  name="Phone"
  parameters={{
    docs: {
      description: {
        story: 'On a phone there is no Tab key, so the sheet offers a 「キューに追加」 button.',
      },
    },
  }}
>
  <div class="mx-auto max-w-sm py-4">
    <Composer
      agentName="assistant"
      running
      mobile
      value="出典のURLも添えて"
      queue={[{ submissionId: 3, mode: 'followUp', text: '最後に3行で要約して' }]}
      onsend={noop}
      onqueue={noop}
      oncancel={noop}
    />
  </div>
</Story>

<Story
  asChild
  name="Conversation"
  parameters={{
    docs: {
      description: {
        story:
          'Try it: send a message, then type while the agent runs. Enter steers the run; Tab queues the message behind it, and the agent runs the queue in order once the run ends. Stop withdraws the queue with the run. Each run here ends on its own after a moment.',
      },
    },
  }}
>
  <div class="mx-auto flex max-w-composer flex-col gap-6 py-4">
    <div class="flex flex-col gap-3">
      {#each log as entry (entry.id)}
        {#if entry.role === 'user'}
          <Message role="user">{entry.text}</Message>
        {:else if entry.role === 'thinking'}
          <Message role="thinking" typing>{entry.text}</Message>
        {:else}
          <Message role="assistant"><p>{entry.text}</p></Message>
        {/if}
      {/each}
    </div>
    <Composer
      agentName="assistant"
      {running}
      {queue}
      onsend={send}
      onqueue={(text) => queue.push({ submissionId: nextSubmission++, mode: 'followUp', text })}
      oncancel={cancel}
    />
  </div>
</Story>

<Story
  name="Read a long queued message"
  asChild
  play={async ({ canvas }) => {
    const item = canvas.getByText(/添付資料の最後/)
    const read = await canvas.findByRole('button', { name: '全文を表示' })
    await expect(item.scrollHeight).toBeGreaterThan(item.clientHeight)
    await userEvent.click(read)
    await expect(item.scrollHeight).toBe(item.clientHeight)
    await userEvent.click(canvas.getByRole('button', { name: '本文を折りたたむ' }))
    await expect(item.scrollHeight).toBeGreaterThan(item.clientHeight)
  }}
>
  <div class="w-72 max-w-full">
    <Composer
      agentName="調査係"
      running
      mobile
      queue={[
        {
          submissionId: 1,
          mode: 'followUp',
          text: '添付資料の最後にある表に、月ごとの売上と見通しを追加してください。',
        },
      ]}
      onsend={noop}
      onqueue={noop}
      oncancel={noop}
    />
  </div>
</Story>

<Story
  name="Send and queue"
  tags={['!dev', '!autodocs']}
  args={{
    agentName: 'assistant',
    running: true,
    mobile: true,
    onsend: fn(),
    onqueue: fn(),
    oncancel: fn(),
  }}
  play={async ({ canvas, args }) => {
    const input = canvas.getByRole('textbox')
    await userEvent.type(input, '次の質問をキューへ')
    await userEvent.click(canvas.getByRole('button', { name: 'キューに追加' }))
    await expect(args.onqueue).toHaveBeenCalledWith('次の質問をキューへ', [])
    await userEvent.type(input, '今すぐ送る')
    await userEvent.click(canvas.getByRole('button', { name: '送信' }))
    await expect(args.onsend).toHaveBeenCalledWith('今すぐ送る', [])
  }}
/>

<Story
  name="Failed sends retry and discard"
  tags={['!dev', '!autodocs']}
  args={{
    agentName: 'assistant',
    failed: [{ id: 'a', text: 'Durable Objects のアラームについてまとめて', sending: false }],
    onretry: fn(),
    ondiscard: fn(),
    onsend: fn(),
    onqueue: fn(),
    oncancel: fn(),
  }}
  play={async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole('button', { name: '再送' }))
    await expect(args.onretry).toHaveBeenCalledWith('a')
    await userEvent.click(canvas.getByRole('button', { name: '破棄' }))
    await expect(args.ondiscard).toHaveBeenCalledWith('a')
  }}
/>

<Story
  name="Long unsent message on a phone"
  asChild
  play={async ({ canvas }) => {
    const message = canvas.getByText(/最初の下書き/)
    const more = await canvas.findByRole('button', { name: '全文を表示' })
    await expect(message.clientWidth).toBeGreaterThan(130)
    await expect(message.scrollHeight).toBeGreaterThan(message.clientHeight)
    await userEvent.click(more)
    await waitFor(() => expect(message.scrollHeight).toBe(message.clientHeight))
    await userEvent.click(canvas.getByRole('button', { name: '本文を折りたたむ' }))
    await userEvent.click(canvas.getByRole('button', { name: '入力欄に戻す' }))
    await expect(canvas.getByRole('textbox')).toHaveFocus()
  }}
>
  <div class="w-72 max-w-full py-4">
    <Composer
      agentName="Kodama"
      mobile
      unsent={[
        {
          id: 'a',
          text: '最初の下書きです。\n来週の発表に向けて、各チームの成果と課題をまとめてください。\n資料は明日までにお願いします。',
        },
      ]}
      onsendunsent={noop}
      onrestoreunsent={noop}
      ondropunsent={noop}
      onsend={noop}
      onqueue={noop}
      oncancel={noop}
    />
  </div>
</Story>
