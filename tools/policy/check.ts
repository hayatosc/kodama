/**
 * Repository policy checks that Oxlint cannot express per file: layer import boundaries, TSDoc
 * headers, filename case, Svelte style/SVG exceptions, single Durable Object class, tracked
 * plan folders and SHA-pinned workflow actions. Run with `pnpm policy`; it exits non-zero and prints `path:line rule` per
 * violation.
 *
 * @module
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

/** One violation, printed as `file:line [rule] message`. */
export interface Violation {
  file: string
  line: number
  rule: string
  message: string
}

/** One import or re-export specifier with its line and whether it is type-only. */
export interface ImportRef {
  specifier: string
  line: number
  typeOnly: boolean
}

/** A forbidden import for files whose path matches `files`. */
interface Boundary {
  rule: string
  files: RegExp
  forbid: RegExp
  allowTypeOnly?: boolean
  message: string
}

const TEST_FILE =
  /\.(?:test|stories)\.(?:ts|svelte)$|(?:^|\/)src\/testing\/|(?:^|\/)vitest\.[\w.]*ts$/
const AGENTS = 'packages/agents/'
const UI = 'packages/ui/src/'

const boundaries: Boundary[] = [
  {
    rule: 'lib-is-leaf',
    files: /^packages\/agents\/src\/lib\//,
    forbid: /^\.\.\//,
    message: 'src/lib/ imports nothing else from src/.',
  },
  {
    rule: 'runtime-is-shared',
    files: /^packages\/agents\/src\/agent\/runtime\//,
    forbid: /^\.\.\/(?!\.\.\/|local-db\/)/,
    message: 'agent/runtime/ never imports the agent or dedicated layers (only ../local-db/).',
  },
  {
    rule: 'memory-boundary',
    files: /^packages\/agents\/src\/memory\//,
    forbid: /(?:^|\/)(?:agent\/(?!local-db\/)|tools\/|agent-object\.ts$)/,
    message: 'src/memory/ imports only agent/local-db/ from the agent layer, and never tools/.',
  },
  {
    rule: 'control-plane-boundary',
    files: /^packages\/agents\/src\/control-plane\/(?!workflows\/)/,
    forbid: /(?:^|\/)agent\/|agent-object\.ts$/,
    allowTypeOnly: true,
    message: 'control-plane/ (outside workflows/) imports no agent code (types are allowed).',
  },
  {
    rule: 'tools-no-agent-classes',
    files: /^packages\/agents\/src\/tools\//,
    forbid: /(?:^|\/)(?:agent\/agent\.ts|agent-object\.ts|agent\/dedicated\/)$|\/dedicated\//,
    message: 'tools/ never imports agent classes.',
  },
  {
    rule: 'testing-only-in-tests',
    files: /^packages\/(?:agents|ui)\//,
    forbid: /(?:^|\/)testing\/|^#testing\//,
    message: 'Shared test helpers (src/testing/) are never imported by production code.',
  },
  {
    rule: 'ui-agents-protocol-types',
    files: /^packages\/ui\//,
    forbid: /^@kodama\/agents(?!\/protocol$)/,
    message: 'The UI reads agents data shapes only from @kodama/agents/protocol.',
  },
  {
    rule: 'ui-agents-protocol-types',
    files: /^packages\/ui\//,
    forbid: /^@kodama\/agents\/protocol$/,
    allowTypeOnly: true,
    message: 'Import @kodama/agents/protocol with `import type` only.',
  },
]

const LAYERS: readonly string[] = ['app', 'pages', 'widgets', 'features', 'entities', 'shared']

/** Every `import`/`export ... from`/dynamic `import()` specifier in `source`. */
export function importsOf(source: string): ImportRef[] {
  const found: ImportRef[] = []
  const pattern =
    /(?:^|\n)[\t ]*(import|export)(\s+type)?\b[^'";]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|\n)[\t ]*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const match of source.matchAll(pattern)) {
    const specifier = match[3] ?? match[4] ?? match[5]
    if (specifier === undefined) continue
    const offset = match.index + (match[0].startsWith('\n') ? 1 : 0)
    const statement = match[0]
    const typeOnly =
      match[2] !== undefined ||
      /^\s*(?:import|export)\s*\{([^}]*)\}/
        .exec(statement)?.[1]
        ?.split(',')
        .map((part) => part.trim())
        .filter((part) => part !== '')
        .every((part) => part.startsWith('type ')) === true
    found.push({ specifier, line: lineAt(source, offset), typeOnly })
  }
  return found
}

function lineAt(source: string, offset: number): number {
  let line = 1
  for (let index = 0; index < offset; index++) if (source[index] === '\n') line++
  return line
}

/** The script section of a Svelte component, or the whole source of a TS file. */
function scriptOf(file: string, source: string): string {
  if (!file.endsWith('.svelte')) return source
  return source.replace(/<\/script>[\s\S]*?(?=<script\b|$)/g, (block) => '\n'.repeat(lines(block)))
}

function lines(text: string): number {
  return text.split('\n').length - 1
}

function checkBoundaries(file: string, source: string, out: Violation[]) {
  if (TEST_FILE.test(file)) return
  for (const ref of importsOf(scriptOf(file, source))) {
    for (const boundary of boundaries) {
      if (!boundary.files.test(file) || !boundary.forbid.test(ref.specifier)) continue
      if (boundary.allowTypeOnly === true && ref.typeOnly) continue
      out.push({ file, line: ref.line, rule: boundary.rule, message: boundary.message })
    }
    checkLayer(file, ref, out)
  }
}

/** FSD: a layer imports only lower layers; same-layer slices only through `@x`. */
function checkLayer(file: string, ref: ImportRef, out: Violation[]) {
  if (!file.startsWith(UI)) return
  const own = /^packages\/ui\/src\/([a-z]+)\/([^/]+)/.exec(file)
  const target = /^#([a-z]+)\/([^/]+)(\/@x\/)?/.exec(ref.specifier)
  if (!own || !target) return
  const [, ownLayer = '', ownSlice] = own
  const [, targetLayer = '', targetSlice, crossImport] = target
  const from = LAYERS.indexOf(ownLayer)
  const to = LAYERS.indexOf(targetLayer)
  if (from < 0 || to < 0) return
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

function checkTsDoc(file: string, source: string, out: Violation[]) {
  if (!file.endsWith('.ts') || /\.d(?:\.sql)?\.ts$/.test(file) || TEST_FILE.test(file)) return
  const header = /^(?:#![^\n]*\n)?\s*\/\*\*([\s\S]*?)\*\//.exec(source)
  if (!header?.[1]?.includes('@module')) {
    out.push({
      file,
      line: 1,
      rule: 'tsdoc-module',
      message: 'Start the file with a /** ... @module */ header.',
    })
  }
  const all = source.split('\n')
  all.forEach((text, index) => {
    if (
      !/^export (?:default )?(?:async )?(?:function|const|let|class|type(?= [A-Za-z])|interface|enum|abstract class) /.test(
        text,
      )
    )
      return
    let previous = index - 1
    while (previous >= 0 && all[previous]?.startsWith('@')) previous--
    if (previous < 0 || !all[previous]?.trimEnd().endsWith('*/')) {
      out.push({
        file,
        line: index + 1,
        rule: 'tsdoc-export',
        message: 'Document the export with /** */.',
      })
    }
  })
}

function checkFilename(file: string, out: Violation[]) {
  if (!file.endsWith('.ts') || !/^packages\/[^/]+\/(?:src|cli)\//.test(file)) return
  const name = basename(file)
  if (name.startsWith('+') || name.endsWith('.d.sql.ts')) return
  const stem = name.split('.')[0] ?? ''
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(stem)) {
    out.push({
      file,
      line: 1,
      rule: 'kebab-filename',
      message: 'Name TypeScript files in kebab-case.',
    })
  }
}

/** Components drawn with hand-written CSS and SVG instead of Tailwind classes and lucide icons. */
const ILLUSTRATIONS = new Set(['AgentAvatar.svelte', 'Bird.svelte', 'Birdhouse.svelte'])

function checkSvelte(file: string, source: string, out: Violation[]) {
  if (!file.endsWith('.svelte') || file.endsWith('.stories.svelte')) return
  const name = basename(file)
  const style = source.search(/<style\b/)
  if (style >= 0 && !ILLUSTRATIONS.has(name) && name !== 'Prose.svelte') {
    out.push({
      file,
      line: lineAt(source, style),
      rule: 'svelte-no-style',
      message: 'Style with Tailwind classes; <style> is only for agent illustrations and Prose.',
    })
  }
  const svg = source.search(/<svg\b/)
  if (svg >= 0 && !ILLUSTRATIONS.has(name)) {
    out.push({
      file,
      line: lineAt(source, svg),
      rule: 'svelte-no-svg',
      message: 'Use lucide icons instead of hand-written SVG.',
    })
  }
}

function checkTracked(files: string[], out: Violation[]) {
  for (const file of files) {
    if (/^(?:docs\/)?\.?(?:plans?|archives?|notes)\//i.test(file)) {
      out.push({
        file,
        line: 1,
        rule: 'no-plan-folders',
        message: 'Do not track plan or archive folders; git history is the archive.',
      })
    }
    if (file.endsWith('.md') && file.startsWith('packages/') && basename(file) !== 'README.md') {
      out.push({ file, line: 1, rule: 'docs-location', message: 'Keep documentation in docs/.' })
    }
    if (/(?:^|\/)\.dev\.vars(?!\.example$)|(?:^|\/)\.cloudflare\//.test(file)) {
      out.push({
        file,
        line: 1,
        rule: 'no-secrets',
        message: 'Never commit .dev.vars or .cloudflare/.',
      })
    }
  }
}

/** Every remote action pinned to a full commit SHA: a moved tag would run new code with the job's secrets. */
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

/**
 * Deployment invariants: one Durable Object class, `CREDENTIAL_KEK_V1` as the only Worker secret,
 * no D1 in the UI Worker, and every object migration listed in `localMigrations`.
 */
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
  const ui = 'packages/ui/wrangler.jsonc'
  if (/d1_databases/.test(read(ui))) {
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

/** Run every policy over the given tracked files (paths relative to the repository root). */
export function check(files: string[], read: (file: string) => string): Violation[] {
  const out: Violation[] = []
  checkTracked(files, out)
  for (const file of files) {
    if (file.startsWith('.github/')) checkWorkflow(file, read(file), out)
    if (!/^packages\/(?:agents|ui)\/.*\.(?:ts|svelte)$/.test(file)) continue
    const source = read(file)
    checkBoundaries(file, source, out)
    checkTsDoc(file, source, out)
    checkFilename(file, out)
    checkSvelte(file, source, out)
  }
  return out
}

if (import.meta.main) {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter((file) => file !== '')
  const violations = check(files, (file) => readFileSync(file, 'utf8'))
  violations.push(...checkConfig(files, (file) => readFileSync(file, 'utf8')))
  for (const violation of violations) {
    console.error(`${violation.file}:${violation.line} [${violation.rule}] ${violation.message}`)
  }
  if (violations.length > 0) {
    console.error(`${violations.length} policy violation(s).`)
    process.exit(1)
  }
  console.log(`Policy: ${files.length} tracked files checked, 0 violations.`)
}
