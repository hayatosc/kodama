import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

export interface Violation {
  file: string
  line: number
  rule: string
  message: string
}

export interface ImportRef {
  specifier: string
  line: number
}

const TEST_FILE =
  /\.(?:test|stories)\.(?:ts|svelte)$|(?:^|\/)src\/testing\/|(?:^|\/)vitest\.[\w.]*ts$/
const AGENTS = 'packages/agents/'
const UI = 'packages/ui/src/'
const LAYERS: readonly string[] = ['app', 'pages', 'widgets', 'features', 'entities', 'shared']

export function importsOf(source: string): ImportRef[] {
  const found: ImportRef[] = []
  const pattern =
    /(?:^|\n)[\t ]*(?:import|export)(?:\s+type)?\b[^'";]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|\n)[\t ]*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const match of source.matchAll(pattern)) {
    const specifier = match[1] ?? match[2] ?? match[3]
    if (specifier === undefined) continue
    const offset = match.index + (match[0].startsWith('\n') ? 1 : 0)
    found.push({ specifier, line: lineAt(source, offset) })
  }
  return found
}

function lineAt(source: string, offset: number): number {
  let line = 1
  for (let index = 0; index < offset; index++) if (source[index] === '\n') line++
  return line
}

function scriptOf(file: string, source: string): string {
  if (!file.endsWith('.svelte')) return source
  return source.replace(/<\/script>[\s\S]*?(?=<script\b|$)/g, (block) => '\n'.repeat(lines(block)))
}

function templateOf(source: string): string {
  return source.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/g, (block) =>
    '\n'.repeat(lines(block)),
  )
}

const UI_INTERNAL_NOISE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /\breasonOf\s*\(/g,
    'Do not render raw errors with reasonOf() in a template; use formatFailureReason() or mcpFailureWords().',
  ],
  [
    /\{\s*[^}#@/:][^}]*\.(?:modelName|fingerprint)\b[^}]*\}/g,
    'Do not render internal modelName or fingerprint fields directly in user-facing UI.',
  ],
  [
    /\bAGENT_SERVICE\b|agents Worker|mcp-client\.json|Protected Resource Metadata/g,
    'Do not expose internal backend or protocol details in user-facing UI.',
  ],
]

function checkUiNoise(file: string, source: string, out: Violation[]) {
  if (!file.startsWith(UI) || !file.endsWith('.svelte') || TEST_FILE.test(file)) return
  const template = templateOf(source)
  for (const [pattern, message] of UI_INTERNAL_NOISE_PATTERNS) {
    for (const match of template.matchAll(pattern)) {
      out.push({
        file,
        line: lineAt(template, match.index),
        rule: 'ui-no-internal-noise',
        message,
      })
    }
  }
}

function lines(text: string): number {
  return text.split('\n').length - 1
}

function checkFsdLayers(file: string, source: string, out: Violation[]) {
  if (!file.startsWith(UI) || TEST_FILE.test(file)) return
  const own = /^packages\/ui\/src\/([a-z]+)\/([^/]+)/.exec(file)
  if (!own) return
  const [, ownLayer = '', ownSlice] = own
  const from = LAYERS.indexOf(ownLayer)
  if (from < 0) return
  for (const ref of importsOf(scriptOf(file, source))) {
    const target = /^#([a-z]+)\/([^/]+)(\/@x\/)?/.exec(ref.specifier)
    if (!target) continue
    const [, targetLayer = '', targetSlice, crossImport] = target
    const to = LAYERS.indexOf(targetLayer)
    if (to < 0) continue
    if (to < from) {
      out.push({
        file,
        line: ref.line,
        rule: 'fsd-layers',
        message: `${ownLayer} may not import the higher layer ${targetLayer}.`,
      })
    } else if (
      to === from &&
      ownLayer !== 'shared' &&
      ownLayer !== 'app' &&
      ownSlice !== targetSlice &&
      crossImport === undefined
    ) {
      out.push({
        file,
        line: ref.line,
        rule: 'fsd-layers',
        message: `Same-layer slices import each other only through @x (${ref.specifier}).`,
      })
    }
  }
}

function checkWorkflow(file: string, source: string, out: Violation[]) {
  if (!/^\.github\/.*\.ya?ml$/.test(file)) return
  for (const match of source.matchAll(/^[ \t-]*uses:[ \t]*['"]?([^'"\s#]+)/gm)) {
    const target = match[1] ?? ''
    if (target.startsWith('./') || /@[0-9a-f]{40}$/.test(target)) continue
    out.push({
      file,
      line: lineAt(source, match.index),
      rule: 'pinned-actions',
      message: `Pin ${target} to a full commit SHA, with the tag in a comment.`,
    })
  }
}

export function checkConfig(files: string[], read: (file: string) => string): Violation[] {
  const out: Violation[] = []
  const config = `${AGENTS}cloudflare.config.ts`
  const source = read(config)
  const classes = [...source.matchAll(/(\w+):\s*exports\.durableObject\(/g)].map(
    (match) => match[1],
  )
  if (classes.length !== 1 || classes[0] !== 'Agent') {
    out.push({
      file: config,
      line: 1,
      rule: 'single-durable-object',
      message: `Export exactly one Durable Object class, Agent (found: ${classes.join(', ') || 'none'}). Dedicated agents route inside it.`,
    })
  }
  const secrets = [...source.matchAll(/(\w+):\s*bindings\.secret\(/g)].map((match) => match[1])
  if (secrets.some((name) => name !== 'CREDENTIAL_KEK_V1')) {
    out.push({
      file: config,
      line: 1,
      rule: 'only-kek-secret',
      message: `Only CREDENTIAL_KEK_V1 is a Worker secret (found: ${secrets.join(', ')}); provider keys live in the credential vault.`,
    })
  }
  const ui = 'packages/ui/cloudflare.config.ts'
  if (/bindings\.d1\s*\(/.test(read(ui))) {
    out.push({
      file: ui,
      line: 1,
      rule: 'ui-no-d1',
      message: 'Only packages/agents binds D1; the UI reaches data through AgentService.',
    })
  }
  const local = `${AGENTS}src/agent/local-db/local.ts`
  const listed = read(local)
  for (const file of files) {
    const migration = /^packages\/agents\/sql\/durable-object\/migrations\/([^/]+\.sql)$/.exec(
      file,
    )?.[1]
    if (migration !== undefined && !listed.includes(`name: '${migration}'`)) {
      out.push({
        file: local,
        line: 1,
        rule: 'local-migrations-listed',
        message: `Add ${migration} to localMigrations; objects apply only the listed migrations.`,
      })
    }
  }
  return out
}

export function check(files: string[], read: (file: string) => string): Violation[] {
  const out: Violation[] = []
  for (const file of files) {
    if (file.startsWith('.github/')) checkWorkflow(file, read(file), out)
    if (file.startsWith(UI) && /\.(?:ts|svelte)$/.test(file)) {
      const source = read(file)
      checkFsdLayers(file, source, out)
      checkUiNoise(file, source, out)
    }
  }
  return out
}

function gitFiles(...options: string[]): string[] {
  return execFileSync('git', ['ls-files', '-z', ...options], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
}

if (import.meta.main) {
  const deleted = new Set(gitFiles('--deleted'))
  const files = gitFiles('--cached', '--others', '--exclude-standard').filter(
    (file) => !deleted.has(file),
  )
  const violations = check(files, (file) => readFileSync(file, 'utf8'))
  violations.push(...checkConfig(files, (file) => readFileSync(file, 'utf8')))
  for (const violation of violations) {
    console.error(`${violation.file}:${violation.line} [${violation.rule}] ${violation.message}`)
  }
  if (violations.length > 0) {
    console.error(`${violations.length} policy violation(s).`)
    process.exit(1)
  }
  console.log(`Policy: ${files.length} working tree files checked, 0 violations.`)
}
