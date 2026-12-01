/**
 * Oxlint JS plugin wrapper around `eslint-plugin-better-tailwindcss` that also lints static
 * `class="..."` / `valueClass="..."` attributes in `.svelte` templates.
 *
 * Oxlint only hands JS plugins the `<script>` AST of a `.svelte` file. Like
 * `@rsvelte/oxlint-plugin`, this wrapper reads the full `.svelte` file on `Program`, extracts
 * template class attributes with preserved line/column offsets, and feeds synthetic
 * `SvelteStartTag` nodes into `better-tailwindcss`'s native Svelte visitor.
 *
 * @module
 */
import { readFileSync } from 'node:fs'
import betterTailwindcss from 'eslint-plugin-better-tailwindcss'

const SCRIPT_OR_STYLE_OR_COMMENT_RE =
  /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>/gi
const STYLE_BLOCK_RE = /<style\b[^>]*>([\s\S]*?)<\/style>/gi
const ATTR_RE = /\b(class|valueClass)="([^"{}]+)"/g

/** Replaces non-newline characters with spaces so byte offsets and line/column stay exact. */
function blankPreservingLines(match) {
  return match.replace(/[^\r\n]/g, ' ')
}

/** Computes line start offsets for fast index -> { line, column } lookups. */
function computeLineStarts(text) {
  const starts = [0]
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1)
  }
  return starts
}

/** Converts a 0-based string index into a 1-based line and 0-based column. */
function locFromIndex(starts, index) {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid] <= index) lo = mid
    else hi = mid - 1
  }
  return { line: lo + 1, column: index - starts[lo] }
}

/** Collects `.class-name` selectors declared inside `<style>` blocks of the same component. */
function scopedStyleClasses(source) {
  const names = new Set()
  for (const match of source.matchAll(STYLE_BLOCK_RE)) {
    const css = match[1] ?? ''
    for (const sel of css.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)) {
      if (sel[1]) names.add(sel[1])
    }
  }
  return names
}

/** Extracts synthetic `SvelteStartTag` nodes for static class attributes in template markup. */
function extractTemplateTags(source, starts) {
  const masked = source.replace(SCRIPT_OR_STYLE_OR_COMMENT_RE, blankPreservingLines)
  const tags = []
  for (const match of masked.matchAll(ATTR_RE)) {
    const attrName = match[1]
    const value = match[2]
    if (!attrName || !value) continue
    const matchStart = match.index ?? 0
    const quoteIdx = masked.indexOf('"', matchStart)
    const contentStart = quoteIdx + 1
    const contentEnd = contentStart + value.length
    const attrNode = {
      type: 'SvelteAttribute',
      key: { type: 'SvelteName', name: attrName },
      value: [],
    }
    const literalNode = {
      type: 'SvelteLiteral',
      value,
      range: [contentStart, contentEnd],
      loc: {
        start: locFromIndex(starts, contentStart),
        end: locFromIndex(starts, contentEnd),
      },
      parent: attrNode,
    }
    attrNode.value.push(literalNode)
    tags.push({ type: 'SvelteStartTag', attributes: [attrNode] })
  }
  return tags
}

/** Builds a minimal ESLint SourceCode facade over the full `.svelte` file text. */
function createTemplateSourceCode(source, starts) {
  const lines = source.split(/\r?\n/)
  return {
    text: source,
    lines,
    getLines: () => lines,
    getLocFromIndex: (index) => locFromIndex(starts, index),
    getText(node, before = 0, after = 0) {
      if (!node || !node.range) return source
      return source.slice(Math.max(0, node.range[0] - before), node.range[1] + after)
    },
  }
}

const visitedByFile = new Map()

function markVisited(filename, ruleName, source) {
  let entry = visitedByFile.get(filename)
  if (!entry || entry.source !== source) {
    entry = { source, rules: new Set() }
    visitedByFile.set(filename, entry)
  }
  if (entry.rules.has(ruleName)) return false
  entry.rules.add(ruleName)
  return true
}

function wrapRule(ruleName, rule) {
  return {
    ...rule,
    create(ctx) {
      const scriptVisitor = rule.create(ctx)
      const filename = ctx.filename ?? ''
      if (!filename.endsWith('.svelte')) return scriptVisitor

      const origProgram = scriptVisitor.Program
      return {
        ...scriptVisitor,
        Program(programNode) {
          origProgram?.(programNode)

          let source
          try {
            source = readFileSync(filename, 'utf8')
          } catch {
            return
          }
          if (!markVisited(filename, ruleName, source)) return

          const starts = computeLineStarts(source)
          const tags = extractTemplateTags(source, starts)
          if (tags.length === 0) return

          const scopedClasses =
            ruleName === 'no-unknown-classes' ? scopedStyleClasses(source) : undefined
          const templateSourceCode = createTemplateSourceCode(source, starts)
          const templateCtx = Object.create(ctx, {
            sourceCode: { value: templateSourceCode, enumerable: true },
            options: {
              value:
                scopedClasses && scopedClasses.size > 0
                  ? [
                      {
                        ...ctx.options?.[0],
                        ignore: [
                          ...(ctx.options?.[0]?.ignore ?? []),
                          ...[...scopedClasses].map((name) => `^${name}$`),
                        ],
                      },
                    ]
                  : ctx.options,
              enumerable: true,
            },
            report: {
              value(descriptor) {
                const loc = descriptor.loc?.start
                const prefix = loc ? `[${loc.line}:${loc.column + 1}] ` : ''
                const { fix: _omitFix, loc: _omitLoc, node: _omitNode, ...rest } = descriptor
                if ('message' in rest && typeof rest.message === 'string') {
                  const anchor = programNode.loc
                    ? { start: programNode.loc.start, end: programNode.loc.start }
                    : undefined
                  ctx.report({
                    ...rest,
                    ...(anchor ? { loc: anchor } : { node: programNode }),
                    message: `${prefix}${rest.message}`,
                  })
                } else {
                  const anchor = programNode.loc
                    ? { start: programNode.loc.start, end: programNode.loc.start }
                    : undefined
                  ctx.report({ ...rest, ...(anchor ? { loc: anchor } : { node: programNode }) })
                }
              },
              enumerable: true,
            },
          })

          const templateVisitor = rule.create(templateCtx)
          if (typeof templateVisitor.SvelteStartTag !== 'function') return
          for (const tag of tags) {
            templateVisitor.SvelteStartTag(tag)
          }
        },
      }
    },
  }
}

const wrappedRules = Object.fromEntries(
  Object.entries(betterTailwindcss.rules).map(([name, rule]) => [name, wrapRule(name, rule)]),
)

export default {
  ...betterTailwindcss,
  rules: wrappedRules,
}
