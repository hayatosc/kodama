/** Checks the Markdown that Streamdown renders in partial and committed replies. @module */
import { render } from 'svelte/server'
import { expect, test } from 'vite-plus/test'
import Streamdown from './Streamdown.svelte'

test('repairs a possible HTML tag only while the reply is streaming', () => {
  const content = 'Use x<y when sorting.'
  const show = (streaming: boolean) => render(Streamdown, { props: { content, streaming } }).body
  expect(show(true)).toContain('Use x')
  expect(show(true)).not.toContain('when sorting.')
  expect(show(false)).toContain('Use x&lt;y when sorting.')
})

test('renders both fragment targets of a code block and copies from its pre', () => {
  const content =
    '<pre id="sample"><code id="line">x</code></pre>\n\n[Example](#sample) [Line](#line)'
  const { body } = render(Streamdown, { props: { content } })
  for (const [name, tag] of [
    ['sample', 'pre'],
    ['line', 'code'],
  ]) {
    const target = new RegExp(`href="#([^"]+-${name})"`).exec(body)?.[1]
    expect(target).toBeDefined()
    expect(body).toMatch(new RegExp(`<${tag}\\b[^>]* id="${target}"`))
    if (tag === 'pre') expect(body).toContain(`commandfor="${target}"`)
  }
})
