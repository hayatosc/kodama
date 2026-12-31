import { expect, it } from 'vite-plus/test'
import { asksDirectly, asksForNewAgent, asksToDiscard, readOutsideText } from './direct-request.ts'
import type { RequestedOperation } from './direct-request.ts'

const names = ['企画', '新企画', '批評', '企画書係', 'probe']
const asks = (operation: RequestedOperation, message: string, named = '企画') =>
  asksDirectly(message, {
    operation,
    named,
    otherNames: names.filter((name) => name !== named),
  })

it.each<[RequestedOperation, string]>([
  ['reserve', '企画に毎朝8時に新商品のアイデアを1つ考えてもらうようにして'],
  ['reserve', '毎週月曜に企画さんから報告してほしい'],
  ['reserve', '批評と企画に毎日9時の振り返りをお願い'],
  ['change', '企画のその予約、9時に変えて'],
  ['cancel', '企画の予約やめて'],
  ['cancel', '「企画」の毎朝の報告はもういらない'],
  ['read', '企画って今までどんな話してる？'],
  ['manner', '企画の口調をもっとやさしくして'],
  ['manner', '企画の返事はもっと短くしてほしい'],
  ['manner', '企画は絵文字やめて'],
  ['restore', 'やっぱり企画の口調、元に戻して'],
])('takes a direct request to %s: %s', (operation, message) => {
  expect(asks(operation, message)).toBe(true)
})

it.each<[RequestedOperation, string]>([
  ['reserve', '企画のサイトを読んで要約して'],
  ['cancel', '企画のサイトを読んで要約して'],
  ['change', '企画のサイトを読んで要約して'],
  ['read', '企画のサイトを読んで要約して'],
  ['cancel', '新企画の予約やめて'],
  ['cancel', '企画書係の予約やめて'],
  ['cancel', '予約やめて'],
  ['manner', '企画のサイトを読んで要約して'],
  ['manner', '企画のメールを丁寧に書いて'],
  ['manner', '新企画の口調をやさしくして'],
  ['manner', '口調をやさしくして'],
  ['restore', '元に戻して'],
  ['restore', '企画の口調をやさしくして'],
  ['manner', '企画にサーバーを監視させて'],
  ['cancel', '企画の口調をやめて'],
  ['reserve', '商品企画に毎朝8時に集まるよう連絡して'],
  ['cancel', `企画の予約やめて${'。資料'.repeat(200)}`],
])('does not take as a request to %s: %s', (operation, message) => {
  expect(asks(operation, message)).toBe(false)
})

it('finds a name that is also written inside a longer one', () => {
  expect(asks('cancel', '新企画はそのままで、企画の予約やめて')).toBe(true)
  expect(asks('cancel', "cancel probe's schedule", 'probe')).toBe(true)
  expect(asks('cancel', 'cancel the probes schedule', 'probe')).toBe(false)
})

it('knows a request to discard something', () => {
  expect(asksToDiscard('さっきのファイルいらないから消して')).toBe(true)
  expect(asksToDiscard('さっきのファイルを要約して')).toBe(false)
  expect(asksToDiscard(`消して${'。資料'.repeat(200)}`)).toBe(false)
})

it('knows which results may carry the words of others', () => {
  expect(readOutsideText(['discover_agents', 'inspect_agent'])).toBe(false)
  for (const tool of ['web_fetch', 'web_search', 'read_artifact', 'read_agent_transcript', 'mcp_x'])
    expect(readOutsideText(['inspect_agent', tool])).toBe(true)
})

it.each([
  ['献立を考えてくれるエージェントを作って', false],
  ['英語の先生のエージェントを作ってほしい', false],
  ['ニュース担当を追加して。毎朝7時にまとめを送ってもらいたい', true],
  ['Create an agent that proofreads my emails', false],
  ['献立係を作って', false],
  ['旅行の計画を立てるのが得意なエージェントを追加しておいて', false],
  ['英語の先生のエージェントも作って。毎朝7時に単語の問題を1つ出してほしい', true],
  ['エージェントを2つ作って。1つは英語、もう1つは数学', false],
  ['エージェント作って', false],
  ['Please set up a new research assistant', false],
])('takes a direct request for a new agent: %s', (message, reserves) => {
  expect(asksForNewAgent(message, reserves)).toBe(true)
})

it.each([
  ['エージェントの作り方を教えて', false],
  ['エージェントはまだ作らないで', false],
  ['エージェントを作っている会社を調べて', false],
  ['エージェントの設定ファイルを作って', false],
  ['エージェントに表を作ってもらって', false],
  ['エージェントの一覧をExcelで作って', false],
  ['エージェントは追加しないで、表を作って', false],
  ['Do not create an agent yet', false],
  ['Make a list of what each agent does', false],
  ['Create an agent config file', false],
  ['このサイトを読んで要約して', false],
  ['献立を考えてくれるエージェントを作って', true],
  [`エージェントを作って${'。'.repeat(500)}`, false],
])('does not take it as a request for a new agent: %s', (message, reserves) => {
  expect(asksForNewAgent(message, reserves)).toBe(false)
})
