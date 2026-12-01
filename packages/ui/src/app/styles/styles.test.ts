/**
 * Verifies that every Tailwind utility in `packages/ui/src` compiles against the locked-down
 * theme in `index.css`, and that banned patterns (`@apply`, `tailwind-variants`, `focusRing`,
 * arbitrary pixel widths, off-scale spacing, or off-palette colors) do not creep back in.
 *
 * @module
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { compile } from 'tailwindcss'
import { describe, expect, it } from 'vite-plus/test'

const UI_SRC = path.resolve(import.meta.dirname, '../..')
const INDEX_CSS = path.resolve(import.meta.dirname, 'index.css')

/** Classes declared in `tokens.css`, scoped illustration styles, or Tailwind marker tokens. */
const NON_UTILITY_CLASSES = new Set([
  'prose',
  'peer',
  'group',
  'group/tool',
  'group/accordion',
  'group/dialog',
  'group/field',
  'group/item',
  '@container',
  'type-2xl',
  'type-lg',
  'type-base',
  'type-base-semibold',
  'type-sm',
  'type-sm-semibold',
  'type-xs',
  'mono-sm',
  'mono-xs',
  // Scoped SVG classes in Bird, Birdhouse, and AgentAvatar
  'avatar',
  'disc',
  'gray',
  'fill',
  'z',
  'mark',
  'badge',
  'bird',
  'tiny',
  'lid',
  'eye',
  'hl',
  'breath',
  'bod',
  'tail',
  'feet',
  'body-edge',
  'facewhite',
  'wing',
  'featherlines',
  'paper',
  'ink',
  'ink-2',
  'blush',
  'eyes',
  'beak',
  'beak-top',
  'bill-line',
  'fold',
  'handle',
  'glass',
  'pen',
  'pen-body',
  'pen-tip',
  'ground',
  'post',
  'wood-side',
  'wood',
  'flag',
  'pole',
  'roof-side',
  'roof',
  'hole',
  'hole-rim',
])

/** Standard discrete Tailwind spacing steps permitted across UI components. */
const ALLOWED_SPACING_STEPS = new Set([
  '0',
  '0.5',
  '1',
  '1.5',
  '2',
  '2.5',
  '3',
  '3.5',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
  '11',
  '12',
  '14',
  '16',
  '20',
  '24',
  '28',
  '32',
  '36',
  '40',
  '44',
  '48',
  '52',
  '56',
  '60',
  '64',
  '72',
  '80',
  '96',
])

const SPACING_NUMERIC_RE =
  /(?:^|:)-?(?:p|px|py|ps|pe|pt|pb|pl|pr|m|mx|my|ms|me|mt|mb|ml|mr|gap|gap-x|gap-y|space-x|space-y|w|h|size|min-w|max-w|min-h|max-h|inset|inset-x|inset-y|top|right|bottom|left|start|end|translate-x|translate-y|scroll-m|scroll-mx|scroll-my|scroll-ms|scroll-me|scroll-mt|scroll-mb|scroll-p|scroll-px|scroll-py|scroll-ps|scroll-pe|scroll-pt|scroll-pb|basis)-(\d+(?:\.\d+)?)$/

function isOffScaleSpacing(token: string): boolean {
  const match = SPACING_NUMERIC_RE.exec(token)
  return Boolean(match?.[1] && !ALLOWED_SPACING_STEPS.has(match[1]))
}

function findPackageDir(pkgName: string, base: string): string | null {
  let dir = base
  while (true) {
    const candidate = path.join(dir, 'node_modules', pkgName, 'package.json')
    if (existsSync(candidate)) return path.dirname(candidate)
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

function resolveCssImport(id: string, base: string): string {
  if (id.startsWith('.')) return path.resolve(base, id)
  const req = createRequire(path.join(base, 'package.json'))
  try {
    return req.resolve(id)
  } catch {
    const [first = '', second = ''] = id.split('/')
    const pkgName = id.startsWith('@') ? `${first}/${second}` : first
    const subPath = id.slice(pkgName.length) || '.'
    const pkgDir =
      findPackageDir(pkgName, base) ?? findPackageDir(pkgName, path.resolve(UI_SRC, '..'))
    if (!pkgDir) throw new Error(`Package not found: ${pkgName}`)
    const raw: unknown = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
    if (typeof raw === 'object' && raw !== null) {
      const exportsField = 'exports' in raw ? raw.exports : undefined
      if (
        typeof exportsField === 'object' &&
        exportsField !== null &&
        !Array.isArray(exportsField)
      ) {
        const entry: unknown = Object.getOwnPropertyDescriptor(
          exportsField,
          subPath === '.' ? '.' : `.${subPath}`,
        )?.value
        if (typeof entry === 'string') return path.resolve(pkgDir, entry)
        if (typeof entry === 'object' && entry !== null) {
          const style =
            'style' in entry && typeof entry.style === 'string' ? entry.style : undefined
          const fallback =
            'default' in entry && typeof entry.default === 'string' ? entry.default : undefined
          if (style ?? fallback) return path.resolve(pkgDir, style ?? fallback ?? '')
        }
      }
      if ('style' in raw && typeof raw.style === 'string' && subPath === '.') {
        return path.resolve(pkgDir, raw.style)
      }
    }
    throw new Error(`Cannot resolve CSS import: ${id} from ${base}`)
  }
}

function walkUiFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkUiFiles(full))
    else if (/\.(svelte|ts|css)$/.test(entry.name) && !entry.name.endsWith('.test.ts'))
      out.push(full)
  }
  return out.sort()
}

/**
 * Extracts balanced argument bodies for calls to `fnName(...)`, respecting quotes and nested
 * parentheses (such as `calc(100%-2rem)` or `:is(a,button)` inside utility classes).
 */
function extractCallBodies(source: string, fnName: string): string[] {
  const bodies: string[] = []
  const callRe = new RegExp(`\\b${fnName}\\(`, 'g')
  for (const match of source.matchAll(callRe)) {
    const openIdx = (match.index ?? 0) + match[0].length - 1
    let depth = 1
    let quote: string | null = null
    let i = openIdx + 1
    while (i < source.length && depth > 0) {
      const ch = source[i]
      if (quote) {
        if (ch === '\\') i += 1
        else if (ch === quote) quote = null
      } else if (ch === "'" || ch === '"' || ch === '`') {
        quote = ch
      } else if (ch === '(') {
        depth += 1
      } else if (ch === ')') {
        depth -= 1
      }
      i += 1
    }
    if (depth === 0) bodies.push(source.slice(openIdx + 1, i - 1))
  }
  return bodies
}

/**
 * Extracts static utility tokens from `class="..."` / `valueClass="..."` attributes, `cn(...)`
 * calls, and `variants(...)` definitions.
 */
function extractClassTokens(source: string): string[] {
  const tokens: string[] = []
  const push = (raw: string) => {
    for (const token of raw.trim().split(/\s+/)) {
      if (!token || NON_UTILITY_CLASSES.has(token) || token.includes('${')) continue
      tokens.push(token)
    }
  }

  for (const match of source.matchAll(/\b(?:class|valueClass)="([^"{}]+)"/g)) {
    if (match[1]) push(match[1])
  }

  for (const body of extractCallBodies(source, 'cn')) {
    // Strip equality comparisons (=== 'foo' / !== 'foo') before collecting class string literals.
    const cleaned = body.replace(/(?:===|!==)\s*(['"])(?:\\.|(?!\1).)*\1/g, '')
    for (const str of cleaned.matchAll(/(['"])((?:\\.|(?!\1).)+)\1/g)) {
      if (str[2]) push(str[2])
    }
  }

  for (const body of extractCallBodies(source, 'variants')) {
    const cleaned = body
      .replace(/\bdefaultVariants\s*:\s*\{[^}]*\}/g, '')
      .replace(/(['"])(?:\\.|(?!\1).)+\1\s*:/g, '')
    for (const str of cleaned.matchAll(/(['"])((?:\\.|(?!\1).)+)\1/g)) {
      if (str[2]) push(str[2])
    }
  }

  return tokens
}

describe('UI Tailwind architecture', () => {
  it('compiles all utility classes under the locked design theme and discrete spacing scale', async () => {
    const css = readFileSync(INDEX_CSS, 'utf8')
    expect(css).not.toContain('[data-slot=')
    expect(css.split('\n').length).toBeLessThan(260)

    const compiler = await compile(css, {
      base: path.dirname(INDEX_CSS),
      loadStylesheet: async (id, base) => {
        const resolved = resolveCssImport(id, base)
        return {
          path: resolved,
          base: path.dirname(resolved),
          content: readFileSync(resolved, 'utf8'),
        }
      },
    })

    // Confirm disallowed fonts, font weights, default palette colors, and unlisted shadows are rejected.
    const baselineLen = compiler.build([]).length
    for (const banned of ['font-serif', 'font-medium', 'font-bold', 'bg-red-500', 'shadow-md']) {
      expect(compiler.build([banned]).length, `Expected ${banned} to be rejected`).toBe(baselineLen)
    }
    for (const offScale of ['px-1.25', 'py-1.75', 'w-13', 'w-55', 'sm:-translate-x-1.25']) {
      expect(isOffScaleSpacing(offScale), `Expected ${offScale} to be off-scale`).toBe(true)
    }
    for (const onScale of ['px-1.5', 'w-12', 'w-1/2', 'max-w-message', 'delay-200', 'border-3']) {
      expect(isOffScaleSpacing(onScale), `Expected ${onScale} to be allowed`).toBe(false)
    }

    const files = walkUiFiles(UI_SRC).filter((file) => /\.(svelte|ts)$/.test(file))
    const failed: string[] = []
    const seen = new Set<string>()
    let prevLen = baselineLen

    for (const file of files) {
      const rel = path.relative(UI_SRC, file)
      const content = readFileSync(file, 'utf8')
      for (const token of extractClassTokens(content)) {
        if (isOffScaleSpacing(token)) {
          failed.push(`${token} (off-scale spacing in ${rel})`)
          continue
        }
        if (/\[\d+(?:\.\d+)?px\]/.test(token)) {
          failed.push(`${token} (arbitrary px value in ${rel})`)
          continue
        }
        if (seen.has(token)) continue
        seen.add(token)
        const outLen = compiler.build([token]).length
        if (outLen === prevLen) {
          failed.push(`${token} (${rel})`)
        }
        prevLen = outLen
      }
    }

    expect(failed).toEqual([])
  })

  it('forbids @apply, legacy class libraries, focusRing, and redundant [&_svg] sizing rules', () => {
    const violations: string[] = []
    for (const file of walkUiFiles(UI_SRC)) {
      const rel = path.relative(UI_SRC, file)
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, index) => {
        if (/@apply\b/.test(line) && !line.includes('without @apply')) {
          violations.push(`${rel}:${index + 1}: @apply`)
        }
        if (
          /\btailwind-variants\b|\btailwind-merge\b|\bfocusRing\b|from\s+['"]clsx['"]/.test(line)
        ) {
          violations.push(`${rel}:${index + 1}: banned helper`)
        }
        if (/\[&_svg:not\(\[class\*='size-'\]\)\]/.test(line)) {
          violations.push(`${rel}:${index + 1}: redundant [&_svg] size rule`)
        }
        if (/\[--[a-z0-9-]+:/i.test(line) && (line.includes('class=') || line.includes('cn('))) {
          violations.push(`${rel}:${index + 1}: inline [--custom-prop:...] in class`)
        }
      })
    }
    expect(violations).toEqual([])
  })
})
