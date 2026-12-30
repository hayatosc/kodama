import { expect, test } from 'vite-plus/test'
import { copyOfMarkdown } from './copy.js'

const mail = [
  '**件名：Re: 出店のご案内**',
  '',
  '山本様',
  '',
  'お世話になっております。  ',
  '以下のとおり回答します。',
  '',
  '1. **両日**とも出店します。',
  '2. 電源は1口です。',
  '   - 延長コードあり',
  '',
  'よろしくお願いします。',
].join('\n')

test('copies a mail without Markdown marks', () => {
  expect(copyOfMarkdown(mail).text).toBe(
    [
      '件名：Re: 出店のご案内',
      '',
      '山本様',
      '',
      'お世話になっております。',
      '以下のとおり回答します。',
      '',
      '1. 両日とも出店します。',
      '2. 電源は1口です。',
      '  - 延長コードあり',
      '',
      'よろしくお願いします。',
    ].join('\n'),
  )
})

test('keeps the formatting for apps that take it', () => {
  const { html } = copyOfMarkdown(mail)
  expect(html).toContain('<strong>件名：Re: 出店のご案内</strong>')
  expect(html).toContain('お世話になっております。<br>')
  expect(html).not.toContain('class=')
})

test('separates table cells with tabs, so that a spreadsheet takes them', () => {
  const { text, html } = copyOfMarkdown('| 品名 | 数 |\n| - | -: |\n| **りんご** | 1,200 |')
  expect(text).toBe('品名\t数\nりんご\t1,200')
  expect(html).toContain('<td>1,200</td>')
})

test('names the address of a link once', () => {
  const { text, html } = copyOfMarkdown(
    '[東京ガス](https://example.com/a?b=1&c=2)と https://example.org/x と [**注**](mailto:a@example.com)',
  )
  expect(text).toBe('東京ガス (https://example.com/a?b=1&c=2)と https://example.org/x と 注')
  expect(html).toContain('<a href="https://example.com/a?b=1&amp;c=2">東京ガス</a>')
})

test('leaves code, tasks, and typed marks as they are', () => {
  const { text } = copyOfMarkdown(
    '```ts\nconst a = 1\n\n  b()\n```\n\n- [x] 済み\n- [ ] まだ\n\n3 < 5 \\* 2\n\n5. 続き',
  )
  expect(text).toBe('const a = 1\n\n  b()\n\n- ☑ 済み\n- ☐ まだ\n\n3 < 5 * 2\n\n5. 続き')
})

test('escapes text in the formatted copy', () => {
  expect(copyOfMarkdown('`<b>` & "x"').html).toBe(
    '<p><code>&lt;b&gt;</code> &amp; &quot;x&quot;</p>',
  )
})

test('does not repeat an address that is its own text', () => {
  expect(copyOfMarkdown('https://ja.wikipedia.org/wiki/桜 と www.example.com').text).toBe(
    'https://ja.wikipedia.org/wiki/桜 と www.example.com',
  )
})

test('copies an address whose escapes are broken', () => {
  expect(copyOfMarkdown('[a](https://example.com/%E0%A4%A)').text).toContain('a (https://')
})
