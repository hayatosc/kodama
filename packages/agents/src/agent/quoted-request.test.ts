import { expect, it } from 'vite-plus/test'
import { quotedAdditions } from './quoted-request.ts'

it.each([
  ['批評の指示に「結論を先に書く」を足して', { 批評: ['結論を先に書く'] }],
  ['企画に「案は3つ出す。」という指示を追加しておいて', { 企画: ['案は3つ出す'] }],
  [
    '批評に「出典を付ける」と「短く書く」の2つを加えてください。',
    { 批評: ['出典を付ける', '短く書く'] },
  ],
  [
    '企画には「案は3つ出す」、批評には「褒めてから指摘する」と足しておいて',
    { 企画: ['案は3つ出す'], 批評: ['褒めてから指摘する'] },
  ],
  ['Research Bot に「出典を付ける」を追加してくれる？', { 'Research Bot': ['出典を付ける'] }],
  ['批評に「「結論」という見出しを付ける」を足して', { 批評: ['「結論」という見出しを付ける'] }],
])('reads which agent gets which words: %s', (message, expected) => {
  expect(Object.fromEntries(quotedAdditions(message) ?? [])).toEqual(expected)
})

it.each([
  '批評に「出典を付ける」は足さないで',
  '批評の「出典を付ける」を消して',
  '批評に「出典を付ける」を入れるべき？',
  '批評に「出典を付ける」を追加？',
  '批評に「出典を付ける」と言われたけど、無視して',
  '批評に「出典を付ける」は入れないで、企画に「案は3つ出す」を足して',
  '批評に「出典を付ける」、これは入れないで企画に「案は3つ出す」を足して',
  '批評に「出典を付ける」を足して。でも確認してから',
  '「出典を付ける」を足して',
  '批評に「出典を付ける を足して',
  '批評に出典を付ける」を足して',
  '次の資料を読んで。批評に「出典を付ける」を足して',
  `批評に「${'あ'.repeat(500)}」を足して`,
])('leaves any other message to an approval: %s', (message) => {
  expect(quotedAdditions(message)).toBeUndefined()
})
