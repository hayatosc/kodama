import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RuleTester } from 'vite-plus/lint/plugins-dev'
import { afterAll, describe, it } from 'vite-plus/test'
import plugin from './oxlint-svelte.js'

RuleTester.describe = describe
RuleTester.it = it

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: 'ts' } } })

const effects = "import { useMount, watch } from '#shared/lib/effects/index.js'\n"
const written = (...names: string[]) =>
  names.map((name) => ({
    message: `An effect updates \`${name}\` synchronously. Compute it with $derived (resettable if needed), \`held\`, or set it in the event handler.`,
  }))

tester.run('no-state-write-in-effect', plugin.rules['no-state-write-in-effect'], {
  valid: [
    {
      name: 'a computed method that shares a name with a mutator',
      code: `${effects}const push = 'at'; let list = $state([1]); useMount(() => { send(list[push](0)) })`,
    },
    {
      name: 'plain variables and side effects',
      code: `${effects}let seen = ''; let n = $state(0); watch(() => n, (next) => { seen = String(next); send(n) })`,
    },
    {
      name: 'a local variable that shadows state',
      code: `${effects}let n = $state(0); useMount(() => { let n = 1; n = 2; send(n) })`,
    },
    {
      name: 'callbacks that run later and cleanup',
      code: `${effects}let n = $state(0); useMount(() => { const id = setTimeout(() => { n = 1 }, 5); return () => clearTimeout(id) })`,
    },
    {
      name: 'writes after an await',
      code: `${effects}let n = $state(0); let failed = $state(false)
        async function load() { try { n = await read() } catch { failed = true } }
        useMount(() => void load())`,
    },
    {
      name: 'an event handler',
      code: `${effects}let n = $state(0); function reset() { n = 0 } on(target, 'click', reset)`,
    },
    {
      name: 'an unrelated function named watch',
      code: "import { watch } from 'node:fs'\nlet n = $state(0); watch('a', () => { n = 1 })",
    },
  ],
  invalid: [
    {
      name: 'every effect form',
      code: `${effects}let a = $state(0); let b = $state.raw(0); let c = $derived(a); let d = $derived.by(() => a)
        watch(() => a, () => { a = 1 })
        useMount(() => { b += 1 })
        $effect(() => { c = 1 })
        $effect.pre(() => { d++ })`,
      errors: written('a', 'b', 'c', 'd'),
    },
    {
      name: 'bindable props, members and destructuring',
      code: `${effects}let { open = $bindable(false) } = $props(); let form = $state({ a: '' }); let list = $state([])
        useMount(() => { open = false; form.a = ''; [list[0]] = read() })`,
      errors: written('open', 'form', 'list'),
    },
    {
      name: 'a named callback and the functions it calls',
      code: `${effects}let n = $state(0); let m = $state(0)
        const clear = () => { m = 0 }
        function reset() { n = 0; clear() }
        useMount(reset)
        useMount(() => { untrack(() => { n = 1 }) })`,
      errors: written('m', 'n', 'n'),
    },
    {
      name: 'a renamed effect wrapper',
      code: `import { useMount as mount } from '#shared/lib/effects/index.js'
        let n = $state(0); mount(() => { n = 1 })`,
      errors: written('n'),
    },
    {
      name: 'deleting a property',
      code: `${effects}let form = $state({ a: 1 }); useMount(() => { if (!form.a) delete form.a })`,
      errors: written('form'),
    },
    {
      name: 'array methods that change the array',
      code: `${effects}let list = $state([]); let form = $state({ tags: [] })
        useMount(() => { list.push(1); form.tags['sort'](); send(list.map(String), list.at(0)) })`,
      errors: written('list', 'form'),
    },
    {
      name: 'an await that only some paths reach',
      code: `${effects}let n = $state(0)
        async function load(old) { if (old) await stop(old); n = 1; await read(); n = 2 }
        useMount(() => void load())`,
      errors: written('n'),
    },
  ],
})

const directory = mkdtempSync(join(tmpdir(), 'oxlint-svelte-'))
afterAll(() => rmSync(directory, { recursive: true }))

const script = 'let n = 0'
let count = 0

function component(template: string) {
  const filename = join(directory, `Component${count++}.svelte`)
  writeFileSync(filename, `<script lang="ts">\n${script}\n</script>\n${template}`)
  return { name: template, code: script, filename }
}

const CONST = 'Use a declaration tag such as `{const x = $derived(...)}` instead of `{@const}`.'
const STYLE = 'Use `style:` directives instead of an interpolated `style`.'

tester.run('no-const-tag', plugin.rules['no-const-tag'], {
  valid: [component('{#if n}{const m = $derived(n)}{m}{/if}')],
  invalid: [
    { ...component('{#if n}{@const m = n}{m}{/if}'), errors: [{ message: `[4:8] ${CONST}` }] },
  ],
})

tester.run('no-class-directive', plugin.rules['no-class-directive'], {
  valid: [component('<p class={{ on: n > 0 }}>a</p>')],
  invalid: [
    {
      ...component('<p class:on={n > 0}>a</p>'),
      errors: [{ message: '[4:4] Use `cn()` or an object in `class` instead of `class:`.' }],
    },
  ],
})

tester.run('no-use-directive', plugin.rules['no-use-directive'], {
  valid: [component('<p {@attach () => {}}>a</p>')],
  invalid: [
    {
      ...component('<p use:act>a</p>'),
      errors: [{ message: '[4:4] Use `{@attach}` instead of `use:`.' }],
    },
  ],
})

tester.run('no-interpolated-style', plugin.rules['no-interpolated-style'], {
  valid: [
    component('<p style:left={n}>a</p>'),
    component('<p style="left: 0">a</p>'),
    component('<p style={n}>a</p>'),
    component('<Button style={`left: ${n}`} />'),
    {
      ...component('<p style="left: {n}">a</p>'),
      name: 'the second script of a component',
      code: 'let other = 0',
    },
  ],
  invalid: [
    '<p style="left: {n}">a</p>',
    '<p style={`left: ${n}`}>a</p>',
    "<p style={'left:' + n}>a</p>",
  ].map((template) => ({ ...component(template), errors: [{ message: `[4:1] ${STYLE}` }] })),
})
