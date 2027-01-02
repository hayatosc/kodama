import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import agentsPackage from '../../packages/agents/package.json' with { type: 'json' }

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
  /\.(?:test|stories)\.(?:[cm][jt]s|[jt]sx?|svelte)$|(?:^|\/)src\/testing\/|(?:^|\/)vitest\.[\w.]*ts$/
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

function fsdTarget(file: string, specifier: string) {
  const aliased = /^#([a-z]+)\/([^/]+)(\/@x\/)?/.exec(specifier)
  if (aliased) {
    const [, layer = '', slice, crossImport] = aliased
    return { layer, slice, crossImport: crossImport !== undefined }
  }
  const resolved = resolveRelative(file, specifier)
  if (!resolved?.startsWith(UI)) return undefined
  const target = /^packages\/ui\/src\/([a-z]+)\/([^/]+)(\/@x\/)?/.exec(resolved)
  if (!target) return undefined
  const [, layer = '', slice, crossImport] = target
  return { layer, slice, crossImport: crossImport !== undefined }
}

function checkFsdLayers(file: string, source: string, out: Violation[]) {
  if (!file.startsWith(UI) || TEST_FILE.test(file)) return
  const own = /^packages\/ui\/src\/([a-z]+)\/([^/]+)/.exec(file)
  if (!own) return
  const [, ownLayer = '', ownSlice] = own
  const from = LAYERS.indexOf(ownLayer)
  if (from < 0) return
  for (const ref of importsOf(scriptOf(file, source))) {
    const target = fsdTarget(file, ref.specifier)
    if (!target) continue
    const { layer: targetLayer, slice: targetSlice, crossImport } = target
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
      !crossImport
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
  const local = `${AGENTS}src/domains/object-storage/db.ts`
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

const AGENTS_SRC = 'packages/agents/src/'

function importPath(specifier: string) {
  return specifier.replace(/[?#].*$/s, '')
}

const moduleExtension = /\.(?:[cm][jt]s|[jt]sx?)$/u

function modulePath(path: string) {
  return path.replace(moduleExtension, '')
}

function queriesBarrel(path: string) {
  return /(?:^|\/)queries(?:\/|$)/u.test(modulePath(path))
}

function inDomain(file: string, domain: string) {
  const root = `${AGENTS_SRC}domains/${domain}`
  return file.startsWith(`${root}/`) || modulePath(file) === root
}

function resolveRelative(file: string, specifier: string): string | undefined {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return undefined
  const clean = importPath(specifier)
  const parts = file.split('/')
  parts.pop()
  for (const segment of clean.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') parts.pop()
    else parts.push(segment)
  }
  return parts.join('/')
}

const agentExports = new Map(
  Object.entries(agentsPackage.exports).map(([name, path]) => [
    agentsPackage.name + name.slice(1),
    AGENTS + path.slice(2),
  ]),
)

function agentLayer(path: string) {
  if (path === `${AGENTS}cloudflare.config.ts`) return 'entrypoints'
  if (!path.startsWith(AGENTS_SRC)) return undefined
  const relative = modulePath(path.slice(AGENTS_SRC.length))
  if (relative === 'index') return 'entrypoints'
  if (relative === 'protocol' || relative === 'events') return 'protocol'
  return relative.split('/')[0]
}

function domainBoundary(file: string, resolved: string, specifier: string) {
  const domains = `${AGENTS_SRC}domains/`
  const source = modulePath(file.slice(domains.length))
  if (/^object-storage(?:\/|$)/.test(source)) {
    const database = source === 'object-storage/db'
    const migration =
      database &&
      resolved.startsWith(`${AGENTS}sql/durable-object/migrations/`) &&
      resolved.endsWith('.sql') &&
      specifier === `${importPath(specifier)}?raw`
    const query = queriesBarrel(resolved)
    if (database && (query || (resolved.endsWith('.sql') && !migration)))
      return 'agents-storage-migrations-only'
    if (!database && source !== 'object-storage/queries/index' && resolved.endsWith('.sql'))
      return 'agents-storage-no-sql-loaders'
  }
  if (!resolved.startsWith(domains)) return undefined
  const target = modulePath(resolved.slice(domains.length))
  if (
    /^agent\/runtime(?:\/|$)/.test(source) &&
    /^agent(?:\/|$)/.test(target) &&
    !/^agent\/runtime(?:\/|$)/.test(target)
  )
    return 'agents-runtime-boundary'
  if (/^memory(?:\/|$)/.test(source) && /^(?:agent|capabilities|curator-host)(?:\/|$)/.test(target))
    return 'agents-memory-boundary'
  if (
    /^curator-host(?:\/|$)/.test(source) &&
    /^(?:agent|capabilities)(?:\/|$)/.test(target) &&
    target !== 'agent/agent' &&
    !/^(?:agent\/runtime|capabilities\/memory\/curator)(?:\/|$)/.test(target)
  )
    return 'agents-curator-host-boundary'
  return undefined
}

function checkAgentsBoundaries(file: string, source: string, out: Violation[]) {
  if (TEST_FILE.test(file)) return
  const from = agentLayer(file)
  for (const ref of importsOf(source)) {
    const resolved =
      agentExports.get(importPath(ref.specifier)) ?? resolveRelative(file, ref.specifier)
    const to = resolved === undefined ? undefined : agentLayer(resolved)

    if (ref.specifier === 'node:http' || ref.specifier === 'http') {
      out.push({
        file,
        line: ref.line,
        rule: 'agents-no-node-http-in-src',
        message: `Do not import ${ref.specifier} in Worker src/; keep Node.js CLI-only code in packages/agents/cli/.`,
      })
    }
    if (from === 'shared' && resolved !== undefined && to !== 'shared') {
      out.push({
        file,
        line: ref.line,
        rule: 'agents-shared-no-upward-imports',
        message: `src/shared/ is the bottom layer and must not import outside src/shared/ (${ref.specifier}).`,
      })
    }
    if (from === 'protocol' && resolved !== undefined && to !== 'protocol' && to !== 'shared') {
      out.push({
        file,
        line: ref.line,
        rule: 'agents-protocol-boundary',
        message: `src/protocol/ may only import siblings or src/shared/ (${ref.specifier}).`,
      })
    }
    if (from === 'domains' && resolved !== undefined) {
      const rule = domainBoundary(file, resolved, ref.specifier)
      if (rule)
        out.push({
          file,
          line: ref.line,
          rule,
          message: `Disallowed import ${ref.specifier} (resolved to ${resolved}).`,
        })
    }
    if (from === 'domains' && (to === 'usecases' || to === 'entrypoints')) {
      out.push({
        file,
        line: ref.line,
        rule: 'agents-domains-no-upward',
        message: `src/domains/ must not import upward into usecases/ or entrypoints/ (${ref.specifier}).`,
      })
    }
    if (from === 'usecases' && to === 'entrypoints') {
      out.push({
        file,
        line: ref.line,
        rule: 'agents-usecases-no-upward',
        message: `src/usecases/ must not import upward into entrypoints/ (${ref.specifier}).`,
      })
    }
    if (inDomain(file, 'mcp') && resolved !== undefined && inDomain(resolved, 'capabilities/web')) {
      out.push({
        file,
        line: ref.line,
        rule: 'agents-no-mcp-to-web',
        message: `domains/mcp/ must not import from domains/capabilities/web/ (${ref.specifier}); use src/shared/http/.`,
      })
    }
    if (
      inDomain(file, 'object-storage') &&
      resolved !== undefined &&
      resolved.startsWith(`${AGENTS_SRC}domains/`) &&
      !inDomain(resolved, 'object-storage')
    ) {
      out.push({
        file,
        line: ref.line,
        rule: 'agents-object-storage-leaf',
        message: `domains/object-storage/ is a leaf module shared by object roles and must not import sibling domains (${ref.specifier}).`,
      })
    }
    if (
      inDomain(file, 'capabilities') &&
      resolved !== undefined &&
      (queriesBarrel(resolved) || resolved.endsWith('.sql'))
    ) {
      out.push({
        file,
        line: ref.line,
        rule: 'agents-no-sql-in-capabilities',
        message: `domains/capabilities/ must not import SQL queries directly (${ref.specifier}).`,
      })
    }
  }
}

export function check(files: string[], read: (file: string) => string): Violation[] {
  const out: Violation[] = []
  for (const file of files) {
    if (file.startsWith(UI) && /\.(?:ts|svelte)$/.test(file)) {
      const source = read(file)
      checkFsdLayers(file, source, out)
      checkUiNoise(file, source, out)
    } else if (file.startsWith(AGENTS_SRC) && moduleExtension.test(file)) {
      checkAgentsBoundaries(file, read(file), out)
    }
  }
  return out
}

if (import.meta.main) {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter((file) => file !== '' && existsSync(file))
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
