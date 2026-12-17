import { readFileSync } from 'node:fs'
import betterTailwindcss from 'eslint-plugin-better-tailwindcss'

const ATTR_RE = /\b(class|valueClass)="([^"{}]+)"/g

function isTagNameBoundary(ch) {
  return ch === undefined || ch === '>' || ch === '/' || /\s/.test(ch)
}

function findElementBlocks(source, lower, tagName) {
  const openToken = `<${tagName}`
  const closeToken = `</${tagName}`
  const blocks = []
  let cursor = 0
  while (cursor < lower.length) {
    const start = lower.indexOf(openToken, cursor)
    if (start === -1) break
    if (!isTagNameBoundary(lower[start + openToken.length])) {
      cursor = start + openToken.length
      continue
    }
    const openEnd = lower.indexOf('>', start + openToken.length)
    if (openEnd === -1) break
    let searchClose = openEnd + 1
    let closeStart = -1
    let closeEnd = -1
    while (searchClose < lower.length) {
      const candidate = lower.indexOf(closeToken, searchClose)
      if (candidate === -1) break
      if (isTagNameBoundary(lower[candidate + closeToken.length])) {
        const gt = lower.indexOf('>', candidate + closeToken.length)
        if (gt !== -1) {
          closeStart = candidate
          closeEnd = gt + 1
        }
        break
      }
      searchClose = candidate + closeToken.length
    }
    if (closeEnd === -1) {
      blocks.push({ start, end: source.length, bodyStart: openEnd + 1, bodyEnd: source.length })
      break
    }
    blocks.push({ start, end: closeEnd, bodyStart: openEnd + 1, bodyEnd: closeStart })
    cursor = closeEnd
  }
  return blocks
}

function findCommentBlocks(source) {
  const blocks = []
  let cursor = 0
  while (cursor < source.length) {
    const start = source.indexOf('<!--', cursor)
    if (start === -1) break
    const close = source.indexOf('-->', start + 4)
    const end = close === -1 ? source.length : close + 3
    blocks.push({ start, end })
    cursor = end
  }
  return blocks
}

function maskRanges(source, ranges) {
  if (ranges.length === 0) return source
  const chars = [...source]
  for (const { start, end } of ranges) {
    for (let i = start; i < end; i += 1) {
      if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' '
    }
  }
  return chars.join('')
}

function computeLineStarts(text) {
  const starts = [0]
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1)
  }
  return starts
}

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

function scopedStyleClasses(source, styleBlocks) {
  const names = new Set()
  for (const { bodyStart, bodyEnd } of styleBlocks) {
    const css = source.slice(bodyStart, bodyEnd)
    for (const sel of css.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)) {
      if (sel[1]) names.add(sel[1])
    }
  }
  return names
}

function extractTemplateTags(masked, starts) {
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

          const lower = source.toLowerCase()
          const scriptBlocks = findElementBlocks(source, lower, 'script')
          const styleBlocks = findElementBlocks(source, lower, 'style')
          const commentBlocks = findCommentBlocks(source)
          const masked = maskRanges(source, [...scriptBlocks, ...styleBlocks, ...commentBlocks])

          const starts = computeLineStarts(source)
          const tags = extractTemplateTags(masked, starts)
          if (tags.length === 0) return

          const scopedClasses =
            ruleName === 'no-unknown-classes' ? scopedStyleClasses(source, styleBlocks) : undefined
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
                const anchor = programNode.loc
                  ? { start: programNode.loc.start, end: programNode.loc.start }
                  : undefined
                if ('message' in rest && typeof rest.message === 'string') {
                  ctx.report({
                    ...rest,
                    ...(anchor ? { loc: anchor } : { node: programNode }),
                    message: `${prefix}${rest.message}`,
                  })
                } else {
                  ctx.report({
                    ...rest,
                    ...(anchor ? { loc: anchor } : { node: programNode }),
                  })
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
