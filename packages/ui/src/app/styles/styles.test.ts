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
 * Extracts static utility tokens from `class="..."` attributes, `variants.ts` / `row.ts` /
 * `control.ts` / `menu.ts` style constants, and `cn(...)` string arguments (ignoring comparison
 * literals like `=== 'horizontal'`).
 */
function extractClassTokens(source: string): string[] {
  const tokens: string[] = []
  const push = (raw: string) => {
    for (const token of raw.trim().split(/\s+/)) {
      if (!token || NON_UTILITY_CLASSES.has(token) || token.includes('${')) continue
      tokens.push(token)
    }
  }

  for (const match of source.matchAll(/\bclass="([^"{}]+)"/g)) {
    if (match[1]) push(match[1])
  }

  for (const match of source.matchAll(/\bcn\(([\s\S]*?)\)/g)) {
    const inner = match[1]
    if (!inner) continue
    // Strip equality comparisons (=== 'foo' / !== 'foo') before collecting class string literals.
    const cleaned = inner.replace(/(?:===|!==)\s*(['"])(?:\\.|(?!\1).)*\1/g, '')
    for (const str of cleaned.matchAll(/(['"])((?:\\.|(?!\1).)+)\1/g)) {
      if (str[2]) push(str[2])
    }
  }

  return tokens
}

describe('UI Tailwind architecture', () => {
  it('compiles all utility classes under the locked design theme', async () => {
    const css = readFileSync(INDEX_CSS, 'utf8')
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

    // Confirm off-scale spacing, disallowed font weights, and default palette colors are rejected.
    const baselineLen = compiler.build([]).length
    for (const banned of [
      'px-1.25',
      'w-55',
      'font-medium',
      'font-bold',
      'bg-red-500',
      'shadow-md',
    ]) {
      expect(compiler.build([banned]).length, `Expected ${banned} to be rejected`).toBe(baselineLen)
    }

    const files = walkUiFiles(UI_SRC).filter((file) => /\.(svelte|ts)$/.test(file))
    const failed: string[] = []
    const seen = new Set<string>()
    let prevLen = baselineLen

    for (const file of files) {
      const rel = path.relative(UI_SRC, file)
      const content = readFileSync(file, 'utf8')
      for (const token of extractClassTokens(content)) {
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

  it('forbids @apply, tailwind-variants, focusRing, and redundant [&_svg] sizing rules', () => {
    const violations: string[] = []
    for (const file of walkUiFiles(UI_SRC)) {
      const rel = path.relative(UI_SRC, file)
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, index) => {
        if (/@apply\b/.test(line) && !line.includes('without @apply')) {
          violations.push(`${rel}:${index + 1}: @apply`)
        }
        if (/\btailwind-variants\b|\bfocusRing\b/.test(line)) {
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
