import { expect, it } from 'vite-plus/test'
import { printStream, terminalSafe } from './stream.ts'

function stream(events: unknown[]): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
  )
  return new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  })
}

it('renders text across UTF-8 and SSE boundaries without leaking thinking', async () => {
  let output = ''
  await printStream(
    stream([
      {
        type: 'message_update',
        changes: [
          { type: 'thinking_delta', delta: 'private' },
          { type: 'text_delta', delta: 'こんにちは' },
        ],
      },
      { type: 'submission', record: { status: 'done' } },
    ]),
    (text) => {
      output += text
    },
  )
  expect(output).toBe('こんにちは\n')
})

it('rejects model failure and interrupted streams', async () => {
  await expect(
    printStream(
      stream([{ type: 'submission', record: { status: 'unanswered', reason: 'model_error' } }]),
      () => {},
    ),
  ).rejects.toThrow(/model_error/)
  await expect(printStream(stream([]), () => {})).rejects.toThrow(/before completion/)
})

it('prints JSON events for debugging and accepts completed retries', async () => {
  let output = ''
  const event = { type: 'submission', record: { status: 'done' } }
  await printStream(
    stream([event]),
    (text) => {
      output += text
    },
    true,
  )
  expect(JSON.parse(output)).toEqual(event)
})

it('reads a multiline SSE event across CRLF chunks and releases the source', async () => {
  const bytes = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of [
        'event: submission\r',
        '\ndata:{"type":"submission",\r\ndata: "record":{"status":"done"}}\r',
        '\n\r\n',
      ])
        controller.enqueue(new TextEncoder().encode(chunk))
      controller.close()
    },
  })
  let output = ''
  await printStream(
    bytes,
    (part) => {
      output += part
    },
    true,
  )
  expect(output.trim().split('\n')).toHaveLength(1)
  expect(JSON.parse(output)).toMatchObject({ type: 'submission', record: { status: 'done' } })
  expect(bytes.locked).toBe(false)
})

it('renders the start and replacement of a text block before appending deltas', async () => {
  let output = ''
  await printStream(
    stream([
      { type: 'message_start', message: assistant('') },
      {
        type: 'message_update',
        changes: [
          { type: 'block', contentIndex: 0, block: { type: 'text', text: 'One' } },
          { type: 'text_start', contentIndex: 2, block: { type: 'text', text: ' two' } },
          { type: 'text_delta', contentIndex: 2, delta: ' three' },
        ],
      },
      { type: 'message_end', entry: { id: 11, model: [assistant('One two three')] } },
      { type: 'submission', record: { status: 'done', answer: 11 } },
    ]),
    (part) => {
      output += part
    },
  )
  expect(output).toBe('One two three\n')
})

it('resumes a partial answer only for the accepted submission', async () => {
  let output = ''
  await printStream(
    stream([
      { type: 'accepted', submissionId: 3 },
      {
        type: 'snapshot',
        run: { inputs: [2] },
        entries: [],
        generation: { message: assistant('other') },
      },
      {
        type: 'snapshot',
        run: { inputs: [3] },
        entries: [],
        generation: { message: assistant('first') },
      },
      {
        type: 'message_update',
        changes: [{ type: 'text_delta', contentIndex: 0, delta: ' second' }],
      },
      { type: 'message_end', entry: { id: 13, model: [assistant('first second')] } },
      { type: 'submission', record: { status: 'done', answer: 13 } },
    ]),
    (part) => {
      output += part
    },
  )
  expect(output).toBe('first second\n')
})

it('renders a mid-message edit before resuming incremental output', async () => {
  const output: string[] = []
  await printStream(
    stream([
      { type: 'message_start', message: assistant('A') },
      {
        type: 'message_update',
        changes: [{ type: 'text_start', contentIndex: 2, block: { type: 'text', text: 'C' } }],
      },
      {
        type: 'message_update',
        changes: [
          { type: 'text_delta', contentIndex: 0, delta: 'B' },
          { type: 'thinking_delta', contentIndex: 1, delta: 'hidden' },
          { type: 'text_delta', contentIndex: 2, delta: 'D' },
        ],
      },
      {
        type: 'message_update',
        changes: [
          { type: 'text_delta', contentIndex: 2, delta: 'E' },
          { type: 'text_delta', contentIndex: 2, delta: 'F' },
        ],
      },
      { type: 'message_end', entry: { id: 7, model: [assistant('ABCDEF')] } },
      { type: 'submission', record: { status: 'done', answer: 7 } },
    ]),
    (part) => output.push(part),
  )
  expect(output.join('')).toBe('AC\nABCDEF\n')
})

function assistant(text: string) {
  return {
    role: 'assistant',
    content: [
      { type: 'text', text },
      { type: 'thinking', thinking: 'private' },
    ],
  }
}

it('renders a complete message delivered without text deltas exactly once', async () => {
  let output = ''
  await printStream(
    stream([
      { type: 'message_start', message: assistant('CLI_OK') },
      { type: 'message_end', entry: { id: 11, model: [assistant('CLI_OK')] } },
      { type: 'submission', record: { status: 'done', answer: 11 } },
    ]),
    (text) => {
      output += text
    },
  )
  expect(output).toBe('CLI_OK\n')
})

it('recovers missing text from the committed message without duplicating deltas', async () => {
  let output = ''
  await printStream(
    stream([
      { type: 'message_start', message: assistant('') },
      { type: 'message_update', changes: [{ type: 'text_delta', delta: 'CLI_' }] },
      { type: 'message_end', entry: { id: 11, model: [assistant('CLI_OK')] } },
      { type: 'submission', record: { status: 'done', answer: 11 } },
    ]),
    (text) => {
      output += text
    },
  )
  expect(output).toBe('CLI_OK\n')
})

it('replays the requested answer, not the latest answer in the snapshot', async () => {
  let output = ''
  await printStream(
    stream([
      {
        type: 'snapshot',
        entries: [
          { id: 11, model: [assistant('requested answer')] },
          { id: 15, model: [assistant('unrelated later answer')] },
        ],
      },
      { type: 'submission', record: { status: 'done', answer: 11 } },
    ]),
    (text) => {
      output += text
    },
  )
  expect(output).toBe('requested answer\n')
})

it('escapes terminal control sequences in model text but keeps newlines, tabs and emoji', () => {
  expect(terminalSafe('a\u001b]52;c;aGk=\u0007b\n\tc \u202e👩\u200d💻')).toBe(
    'a\\u001b]52;c;aGk=\\u0007b\n\tc \\u202e👩\u200d💻',
  )
})
