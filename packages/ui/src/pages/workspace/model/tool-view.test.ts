import { afterAll, beforeAll, describe, expect, test, vi } from 'vite-plus/test'
import { createdFiles } from './builtin-result.js'
import { toolView } from './tool-view.js'

beforeAll(() => vi.useFakeTimers({ now: new Date(2026, 11, 20), toFake: ['Date'] }))
afterAll(() => vi.useRealTimers())

const agentId = 'abcdb722-73a4-7db0-904b-b954a8481c54'
const agents = [{ agentId, displayName: '調査係' }]

function completed(name: string, args: Parameters<typeof toolView>[0]['args'], result: unknown) {
  const view = toolView(
    { name, args },
    {
      state: 'done',
      result: typeof result === 'string' ? result : JSON.stringify(result),
      durationMs: 120,
    },
    false,
    agents,
  )
  if (view.state !== 'done') throw new Error('Expected a completed tool call')
  return view
}

test('names what is to be remembered without claiming it has been saved', () => {
  const args = { content: 'Prefer tabs' }
  const view = completed(
    'remember',
    { ...args, asked: 'remember this' },
    { status: 'accepted', jobId: 'internal-job' },
  )
  expect(view.summary).toBe('Prefer tabs')
  expect(view.result).toBe('記憶の保存依頼を受け付けました')
  expect(view.fields).toEqual([{ name: '内容', value: 'Prefer tabs' }])
  expect(JSON.stringify(view)).not.toContain('internal-job')
})

describe('contact outcomes', () => {
  test.each([
    ['answered', '返信あり'],
    ['pending', '返信待ち'],
    ['failed', '連絡失敗'],
    ['unanswered', '返信なし'],
  ])('uses the persisted status %s', (status, label) => {
    const view = completed(
      'contact_agent',
      { target: 'another' },
      { status, agentId, answer: 'yes' },
    )
    expect(view.summary).toBe(`調査係\u3000${label}`)
  })
  test('does not infer a reply from plain output', () => {
    const view = completed('contact_agent', { target: agentId }, 'other tool output')
    expect(view.summary).toBe('調査係')
    expect(view.result).toBe('other tool output')
  })
})

describe('task progress', () => {
  const task = {
    slug: 'internal-key',
    title: '資料の準備',
    status: 'in_progress',
    summary: '収集した情報を確認中',
    body: 'internal notes',
    revision: 3,
  }
  test('uses the same public title, status and summary on reads and writes', () => {
    const write = completed('task_write', task, { status: 'applied', recordId: agentId })
    const read = completed('task_read', { slug: task.slug }, task)
    expect(read).toEqual(write)
    expect(read).toMatchObject({
      fields: [],
      summary: task.title,
      result: '進行中\u3000資料の準備\n収集した情報を確認中',
    })
    expect(write.fields).toEqual([])
  })
  test('does not present uncommitted updates as successful', () => {
    const view = completed('task_write', task, { status: 'conflict', reason: 'target_changed' })
    expect(view.result).toContain('更新できませんでした')
    expect(view.result).not.toContain(task.summary)
  })
  test('keeps public updates from a paged task list', () => {
    const view = completed(
      'task_read',
      { cursor: '173:abc' },
      '- [completed] a-1 (rev 3): 準備 — 完了しました\n- [blocked] b (rev 1): 調査 — 回答待ち\n[Continue with cursor=172:b]',
    )
    expect(view.result).toBe(
      '完了\u3000準備 — 完了しました\n中断中\u3000調査 — 回答待ち\nほかにも作業があります',
    )
    expect(completed('task_read', {}, 'No task checkpoints.').result).toBe(
      '記録された作業はありません',
    )
  })
})

describe('reservations', () => {
  const task = {
    id: agentId,
    state: 'active',
    instruction: '日報を作成',
    rule: { kind: 'once', start: new Date(2026, 8, 12, 16, 0).getTime() },
  }
  test('uses the actual scheduled time and instruction on creation and listing', () => {
    const created = completed('schedule_task', { instruction: task.instruction }, task)
    const { id: taskId, rule: schedule, ...rest } = task
    const listed = { taskId, schedule, ...rest }
    const list = completed('list_scheduled_tasks', { cursor: 'cursor' }, { tasks: [listed] })
    expect(created.result).toBe('予約済み\u30009/12 16:00 に1回\u3000日報を作成')
    expect(list.result).toBe(created.result)
    expect(list.fields).toEqual([])
  })
  test('distinguishes a cancellation after a run started from a missing reservation', () => {
    const cancelled = completed(
      'cancel_scheduled_task',
      { task_id: agentId },
      { status: 'cancelled', tooLateForCurrent: true, inFlight: agentId },
    )
    expect(cancelled.result).toBe('取り消し済み\n開始済みの実行は取り消せません')
    expect(
      completed('update_scheduled_task', { task_id: agentId }, { status: 'not_found' }).result,
    ).toBe('予約が見つかりません')
    const start = new Date(2026, 11, 26, 19).getTime()
    expect(
      completed(
        'update_scheduled_task',
        { task_id: agentId, schedule: { kind: 'once', run_at: '2026-12-26T19:00:00+09:00' } },
        {
          status: 'updated',
          task: { state: 'active', schedule: { kind: 'once', start }, instruction: '買い物' },
        },
      ).summary,
    ).toBe('12/26 19:00 に1回')
  })
})

describe('agent tools', () => {
  test('uses the persisted destination across name changes, including in copied inputs', () => {
    const view = completed(
      'contact_agent',
      { target: 'previous-reference', message: '教えて' },
      { status: 'answered', agentId, result: { text: '回答' } },
    )
    expect(view).toMatchObject({
      fields: [{ name: '依頼内容', value: '教えて' }],
      summary: '調査係\u3000返信あり',
      result: '回答',
    })
    expect(
      completed(
        'list_contacts',
        {},
        { contacts: [{ agentId, contactId: 'internal', status: 'pending' }] },
      ).result,
    ).toBe('調査係\u3000返信待ち')
  })
  test.each([
    ['調査係', '調査係'],
    ['以前の名前', '以前の名前'],
    [agentId.replace('abcd', 'ffff'), '不明なエージェント'],
  ])('shows an agent called %s while the call runs, but never an ID', (target, label) => {
    const view = toolView({ name: 'contact_agent', args: { target } }, undefined, true, agents)
    expect(view.summary).toBe(label)
  })
  test('presents the query, name and description on discovery', () => {
    const view = completed(
      'discover_agents',
      { query: '調査', cursor: agentId },
      { agents: [{ ...agents[0], description: '資料を検索' }] },
    )
    expect(view.fields).toEqual([{ name: '検索する言葉', value: '調査' }])
    expect(view.result).toBe('調査係\u3000資料を検索')
  })
  test('shows the name and creation settings in older messages without a second identifier', () => {
    const view = completed(
      'create_agent',
      { displayName: '調査係', slug: 'legacy-name', permissions: 'standard' },
      { agentId, displayName: '調査係', status: 'active' },
    )
    expect(view.fields).toEqual([
      { name: '新しい名前', value: '調査係' },
      { name: '権限', value: '標準' },
    ])
    expect(view.result).toBe('「調査係」を作成しました')
    expect(
      completed(
        'create_agent',
        { displayName: '調査係' },
        {
          agentId,
          displayName: '調査係',
          status: 'active',
          reservations: [
            { instruction: '朝の報告', status: 'active' },
            { instruction: '夜の報告', status: 'failed', error: 'x' },
          ],
        },
      ).result,
    ).toBe('「調査係」を作成しました\n予約済み\u3000朝の報告\n予約できませんでした\u3000夜の報告')
  })
  test('confirms a deleted agent by name', () => {
    const view = completed(
      'delete_agent',
      { target: agentId },
      { agentId, displayName: '調査係', status: 'deleted' },
    )
    expect(view).toMatchObject({ summary: '調査係', fields: [] })
    expect(view.result).toBe('「調査係」を削除しました')
  })
  test('presents another agent’s information and transcript with a readable name', () => {
    const inspect = completed(
      'inspect_agent',
      { target: agentId },
      {
        agentId,
        displayName: '調査係',
        description: '資料を調べる',
        tools: ['web_search'],
        skills: [{ name: '要約', revision: 3 }],
      },
    )
    expect(inspect).toMatchObject({ summary: '調査係', fields: [] })
    expect(inspect.result).toBe('調査係\n資料を調べる\nできること　ウェブ検索\nスキル　要約')
    const history = completed(
      'read_agent_transcript',
      { target: agentId, mode: 'search', query: '月報', cursor: 'internal' },
      { agentId, hits: [{ firstEntry: 52, text: '月報を作ります' }] },
    )
    expect(history.fields).toEqual([{ name: '検索する言葉', value: '月報' }])
    expect(history.result).toBe('月報を作ります')
  })
  test('distinguishes pending, saved and applied configuration changes', () => {
    const target = { target: agentId, expectedVersion: 2 }
    const show = (receipt: unknown) => completed('update_agent_config', target, receipt).result
    expect(
      show({ status: 'deferred', approvalId: 'internal', toolName: 'update_agent_config' }),
    ).toBe('承認を依頼しました')
    expect(show({ version: 3, apply: { appliedVersion: 2 } })).toBe('設定を保存しました')
    expect(show({ version: 3, apply: { appliedVersion: 3 } })).toBe('設定を反映しました')
    expect(
      show({ version: 3, apply: { appliedVersion: 3 }, changes: '指示文\n追加：結論を先に書く' }),
    ).toBe('設定を反映しました\n指示文\n追加：結論を先に書く')
    expect(show({ status: 'unverified', message: 'Internal instructions' })).toBe(
      '設定の反映を確認できませんでした',
    )
  })
  test('leaves external tool output intact', () => {
    const raw = '{"status":"actual result","agentId":"part of the requested data"}'
    expect(completed('custom_tool', { target: 'ユーザー指定の入力' }, raw)).toMatchObject({
      fields: [{ name: 'target', value: 'ユーザー指定の入力' }],
      result: raw,
    })
  })
})

describe('built-in results', () => {
  const web = (data: unknown) => ({ type: 'untrusted_external_data', version: 1, data })

  test.each([
    [
      'web_search',
      web({
        answer: '晴れです。',
        sources: [
          { title: '天気予報', url: 'https://weather.example/' },
          { title: 'https://plain.example/', url: 'https://plain.example/' },
        ],
        provider: 'exa',
      }),
      '晴れです。\n\n出典\n天気予報\nhttps://weather.example/\nhttps://plain.example/',
    ],
    ['web_search', web({ answer: '', sources: [] }), '検索結果はありませんでした'],
    [
      'web_fetch',
      web({ title: '見出し', text: '本文', truncated: true, links: ['https://a.example/'] }),
      '見出し\n\n本文\n\n（続きを省略しました）',
    ],
    ['execute_code', { result: 42, files: [] }, '42'],
    [
      'execute_code',
      { result: 'ok', files: [{ artifactId: 'id', filename: 'a.csv' }] },
      'ok\n\n作成したファイル\na.csv',
    ],
    [
      'execute_code',
      { result: null, files: [{ artifactId: 'id', filename: 'a.csv' }] },
      '作成したファイル\na.csv',
    ],
    ['create_artifact', { artifactId: 'id', filename: 'メモ.txt' }, '「メモ.txt」を保存しました'],
    [
      'read_artifact',
      { artifact: { filename: 'a.txt' }, content: { status: 'text', text: '中身' } },
      'a.txt\n\n中身',
    ],
    ['list_artifacts', [{ artifactId: 'id', filename: 'a.txt' }], 'a.txt'],
    ['list_artifacts', [], 'ファイルはありません'],
    ['delete_artifact', { deleted: true }, 'ファイルを削除しました'],
    ['delete_artifact', { restored: true, filename: 'メモ.txt' }, '「メモ.txt」を元に戻しました'],
    ['memory_list', { memories: [{ id: 'id', kind: 'fact', content: '甘党' }] }, '事実\u3000甘党'],
    ['memory_search', '- [instruction] 敬語で話す', '指示\u3000敬語で話す'],
    ['task_read', 'No task checkpoint named shopping-list.', '記録された作業はありません'],
    ['memory_search', 'No matching memory.', '一致する記憶はありません'],
    ['memory_job_status', { status: 'settled', outcome: 'persisted' }, '記憶を保存しました'],
    ['approval_status', { toolName: 'web_search', state: 'denied' }, 'ウェブ検索\u3000拒否'],
    ['get_usage', { inputTokens: 1200, outputTokens: 30 }, '入力 1,200 トークン\n出力 30 トークン'],
    ['runtime_info', { commit: 'abc', configVersion: 4 }, '設定はバージョン 4 で動作中です'],
  ])('shows %s in words', (name, output, expected) => {
    expect(completed(name, {}, output).result).toBe(expected)
  })

  test('keeps output it cannot read', () => {
    expect(completed('web_search', {}, 'First page').result).toBe('First page')
  })

  test('hides internal identifiers in the arguments', () => {
    expect(completed('read_artifact', { artifactId: 'id' }, { content: {} }).fields).toEqual([])
  })

  test.each([
    ['web_search', 'search_rate_limited', '検索サービスが混み合っています'],
    ['web_fetch', 'fetch_failed', 'ページを開けませんでした'],
    ['web_search', 'web_failed', '検索できませんでした'],
  ])('reports a failed %s as an error (%s)', (name, error, words) => {
    const view = toolView(
      { name, args: {} },
      { state: 'done', result: JSON.stringify({ error }), durationMs: 1 },
      false,
      agents,
    )
    if (view.state !== 'error') throw new Error('Expected a failure')
    expect(view.error).toContain(words)
  })
})

test('lists only the files a tool call saved', () => {
  const file = { artifactId: agentId, filename: 'a.csv', size: 1 }
  const made = [{ artifactId: agentId, filename: 'a.csv' }]
  const output = JSON.stringify({ result: 1, files: [file, file, { ...file, artifactId: '../x' }] })
  expect(createdFiles('create_artifact', {}, JSON.stringify(file))).toEqual(made)
  expect(createdFiles('execute_code', { files: [] }, output)).toEqual(made)
  expect(createdFiles('execute_code', {}, output)).toEqual([])
  expect(createdFiles('list_artifacts', {}, JSON.stringify([file]))).toEqual([])
  expect(createdFiles('execute_code', { files: [] }, 'code_disabled')).toEqual([])
})

test.each([
  [
    'create_artifact',
    '<harness>\n[error] file_does_not_open: "申請書.docx" is not a Word document.\n</harness>',
    '作成したファイルが正しく開けない状態だったため、保存しませんでした。',
  ],
  [
    'execute_code',
    'TypeError: 合計 is not iterable',
    'コードにエラーがあり、最後まで実行できませんでした。',
  ],
  [
    'execute_code',
    'code_build_failed\nExpected "]" but found "}"',
    'コードにエラーがあり、最後まで実行できませんでした。',
  ],
])('words a failed %s without its internal text', (name, result, error) => {
  const view = toolView(
    { name, args: {} },
    { state: 'error', result, startedAt: 0, durationMs: 1 },
    false,
    [],
  )
  expect(view).toMatchObject({ state: 'error', error })
})

test('describes workspaces without their internal data', () => {
  const room = {
    workspaceId: '019abf00-0000-7000-8000-000000000030',
    name: '論文の比較',
    status: 'active',
    goals: '根拠を添えて返す',
    members: [{ agentId: 'a', displayName: 'research' }],
    working: true,
    link: '/workspaces/019abf00-0000-7000-8000-000000000030',
    freshness: 'fresh',
  }
  const view = (name: string, args: Record<string, string | number>, result: unknown) =>
    toolView(
      { name, args },
      { state: 'done', result: JSON.stringify(result), startedAt: 0, durationMs: 1 },
      false,
      [],
    )
  const line = '論文の比較\u3000返信中\u3000research\u3000根拠を添えて返す'
  expect(
    view('discover_workspaces', { query: '論文', limit: 5 }, { workspaces: [room] }),
  ).toMatchObject({
    fields: [{ name: '検索する言葉', value: '論文' }],
    summary: '論文',
    result: line,
  })
  expect(view('discover_workspaces', {}, { workspaces: [] })).toMatchObject({
    result: 'ワークスペースは見つかりませんでした',
  })
  expect(
    view(
      'workspace_overview',
      { workspaceId: room.workspaceId },
      { ...room, available: true, decisions: [{ content: '企業向けは除く' }] },
    ),
  ).toMatchObject({
    fields: [],
    summary: '論文の比較',
    result: `${line}\n決定事項\u3000企業向けは除く`,
  })
  expect(
    view('workspace_status', { workspaceId: room.workspaceId }, { available: false }),
  ).toMatchObject({ fields: [], result: 'このワークスペースの内容は確認できません' })
  expect(view('propose_handoff', { requestText: '比較' }, { handoffKey: 'k' })).toMatchObject({
    fields: [],
    result: '内容はカードで確認できます。',
  })
})

test('shows every search and page that one call carried', () => {
  const answers = [
    { query: '箱根 料金', data: { answer: '1,300円', sources: [] } },
    { query: '熱海 料金', error: 'timeout' },
  ]
  const args = { query: '箱根 料金', more_queries: ['熱海 料金'] }
  const mixed = completed('web_search', args, JSON.stringify({ results: answers }))
  expect(mixed.summary).toBe('箱根 料金（ほか1件）')
  expect(mixed.result).toContain('「箱根 料金」\n\n1,300円')
  expect(mixed.result).toContain('「熱海 料金」')
  expect(mixed.result).not.toContain('timeout')
  const page = { url: 'https://a.example/', data: { title: '料金表', text: '大人 900円' } }
  const pages = completed(
    'web_fetch',
    { url: 'https://a.example/', more_urls: ['https://b.example/', 'https://c.example/'] },
    JSON.stringify({ results: [page] }),
  )
  expect(pages.summary).toBe('a.example（ほか2件）')
  expect(pages.result).toBe('https://a.example/\n\n料金表\n\n大人 900円')
})

test('shows holidays and counted days in plain words', () => {
  const { result } = completed(
    'current_time',
    {},
    'Wed, 30 Dec 2026 16:30:20 +0900\n2027-01-01: Friday (holiday in Japan: 元日)\n2026-12-31 to 2027-01-08: 9 days, 7 weekdays, 6 weekdays without holidays in Japan, 5 for the many companies that close from December 29 to January 3 (tell the user both)\n2026-12-31 to 2027-01-08: 9 days, 7 weekdays',
  )
  expect(result.split('\n').slice(1)).toEqual([
    '2027年1月1日金曜日（元日）',
    '2026年12月31日〜2027年1月8日：9日間（平日7日、祝日を除くと6日、年末年始も除くと5日）',
    '2026年12月31日〜2027年1月8日：9日間（平日7日）',
  ])
})

test('shows looked-up weekdays the way dates are written', () => {
  const view = completed(
    'current_time',
    { dates: ['2027-03-15', '2027-02-29'] },
    'Tue, 29 Dec 2026 23:00:00 +0900\nLast month (先月) was 2026-11, next month (来月) is 2027-01.\n2027-03-15: Monday\n2027-02-29: not a date',
  )
  expect(view.summary).toBe('2027年3月15日月曜日')
  expect(view.result.split('\n').slice(1)).toEqual([
    '2027年3月15日月曜日',
    '2027-02-29: 存在しない日付',
  ])
})

test('shows code and the terms of a search as they were written, under their own names', () => {
  const code = 'const total = 1 + 2\nconsole.log("total", total)'
  expect(completed('execute_code', { code }, '3').fields).toEqual([
    { name: 'コード', value: code, code: true },
  ])
  expect(completed('web_search', { query: '天気', more_queries: ['混雑'] }, '').fields).toEqual([
    { name: '検索する言葉', value: '天気' },
    { name: '同時に検索する言葉', value: '混雑' },
  ])
})
