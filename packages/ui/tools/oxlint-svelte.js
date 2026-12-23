import { readFileSync } from 'node:fs'
import { parse } from 'svelte/compiler'

const FUNCTIONS = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'])
const STATE_RUNES = new Set(['$state', '$derived', '$bindable'])
const EFFECT_WRAPPERS = new Map([
  ['watch', 1],
  ['useMount', 0],
])
const ARRAY_MUTATORS = new Set([
  'copyWithin',
  'fill',
  'pop',
  'push',
  'reverse',
  'shift',
  'sort',
  'splice',
  'unshift',
])
const EFFECT_MODULE = /(?:^|\/)lib\/effects\//

function isNode(value) {
  return typeof value === 'object' && value !== null && typeof value.type === 'string'
}

function childrenOf(node) {
  return Object.entries(node)
    .filter(([key]) => key !== 'parent' && key !== 'loc')
    .flatMap(([, value]) => (Array.isArray(value) ? value : [value]))
    .filter(isNode)
}

function unwrap(node) {
  let inner = node
  while (inner?.type.startsWith('TS') && inner.expression) inner = inner.expression
  return inner
}

function runeOf(node) {
  if (node?.type !== 'CallExpression') return undefined
  const callee = node.callee.type === 'MemberExpression' ? node.callee.object : node.callee
  return callee.type === 'Identifier' ? callee.name : undefined
}

function variableOf(context, identifier) {
  let scope = context.sourceCode.getScope(identifier)
  while (scope) {
    const variable = scope.set.get(identifier.name)
    if (variable) return variable
    scope = scope.upper
  }
  return undefined
}

function isReactive(variable) {
  return (variable?.defs ?? []).some(({ type, node, name }) => {
    if (type !== 'Variable') return false
    if (node.id.type === 'Identifier') return STATE_RUNES.has(runeOf(unwrap(node.init)))
    return name.parent.type === 'AssignmentPattern' && runeOf(name.parent.right) === '$bindable'
  })
}

function functionOf(context, node) {
  const inner = unwrap(node)
  if (!inner) return undefined
  if (FUNCTIONS.has(inner.type)) return inner
  if (inner.type !== 'Identifier') return undefined
  for (const { type, node: definition } of variableOf(context, inner)?.defs ?? []) {
    if (type === 'FunctionName') return definition
    if (type === 'Variable' && FUNCTIONS.has(unwrap(definition.init)?.type))
      return unwrap(definition.init)
  }
  return undefined
}

function effectCallback(context, call) {
  if (runeOf(call) === '$effect') return functionOf(context, call.arguments[0])
  if (call.callee.type !== 'Identifier') return undefined
  const wrapper = variableOf(context, call.callee)?.defs.find(
    ({ type, parent }) => type === 'ImportBinding' && EFFECT_MODULE.test(parent.source.value),
  )
  const index = EFFECT_WRAPPERS.get(wrapper?.node.imported?.name)
  return index === undefined ? undefined : functionOf(context, call.arguments[index])
}

function writtenIdentifiers(target) {
  const inner = unwrap(target)
  if (inner.type === 'Identifier') return [inner]
  if (inner.type === 'MemberExpression') return writtenIdentifiers(inner.object)
  if (inner.type === 'AssignmentPattern') return writtenIdentifiers(inner.left)
  if (inner.type === 'RestElement') return writtenIdentifiers(inner.argument)
  if (inner.type === 'Property') return writtenIdentifiers(inner.value)
  if (inner.type === 'ArrayPattern')
    return inner.elements.filter(isNode).flatMap(writtenIdentifiers)
  if (inner.type === 'ObjectPattern') return inner.properties.flatMap(writtenIdentifiers)
  return []
}

function synchronousWrites(context, callback) {
  const writes = []
  const entered = new Set()

  function enter(fn) {
    if (entered.has(fn)) return
    entered.add(fn)
    visit(fn.body, false)
  }

  function branches(nodes, awaited) {
    return nodes.map((node) => visit(node, awaited)).every(Boolean)
  }

  function write(target, awaited) {
    if (awaited) return
    for (const identifier of writtenIdentifiers(target)) {
      if (isReactive(variableOf(context, identifier))) writes.push({ node: target, identifier })
    }
  }

  function call(node, awaited) {
    const result = visitAll([node.callee, ...node.arguments], awaited)
    if (result) return result
    const { type, object, property, computed } = node.callee
    const method = computed ? property.value : property?.name
    if (type === 'MemberExpression' && ARRAY_MUTATORS.has(method)) write(object, result)
    const untracked = node.callee.type === 'Identifier' && node.callee.name === 'untrack'
    const fn = functionOf(context, untracked ? node.arguments[0] : node.callee)
    if (fn) enter(fn)
    return result
  }

  function visitAll(nodes, awaited) {
    let result = awaited
    for (const node of nodes) result = visit(node, result)
    return result
  }

  function visit(node, awaited) {
    if (!isNode(node) || FUNCTIONS.has(node.type)) return awaited
    switch (node.type) {
      case 'AwaitExpression':
        visit(node.argument, awaited)
        return true
      case 'AssignmentExpression': {
        const result = visitAll([node.left, node.right], awaited)
        write(node.left, result)
        return result
      }
      case 'UpdateExpression':
        write(node.argument, awaited)
        return awaited
      case 'UnaryExpression': {
        const result = visit(node.argument, awaited)
        if (node.operator === 'delete') write(node.argument, result)
        return result
      }
      case 'CallExpression':
        return call(node, awaited)
      case 'IfStatement':
      case 'ConditionalExpression': {
        const tested = visit(node.test, awaited)
        return branches([node.consequent, node.alternate], tested)
      }
      case 'LogicalExpression': {
        const left = visit(node.left, awaited)
        visit(node.right, left)
        return left
      }
      case 'SwitchStatement': {
        const tested = visit(node.discriminant, awaited)
        branches(node.cases, tested)
        return tested
      }
      case 'WhileStatement':
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
        visitAll(childrenOf(node), awaited || node.await === true)
        return awaited || node.await === true
      default:
        return visitAll(childrenOf(node), awaited)
    }
  }

  enter(callback)
  return writes
}

const noStateWriteInEffect = {
  meta: { docs: { description: 'Disallow synchronous state updates inside effects' } },
  create(context) {
    const reported = new Set()
    return {
      CallExpression(call) {
        const callback = effectCallback(context, call)
        if (!callback) return
        for (const { node, identifier } of synchronousWrites(context, callback)) {
          if (reported.has(node)) continue
          reported.add(node)
          context.report({
            node,
            message: `An effect updates \`${identifier.name}\` synchronously. Compute it with $derived (resettable if needed), \`held\`, or set it in the event handler.`,
          })
        }
      },
    }
  },
}

function lineColumn(source, offset) {
  const before = source.slice(0, offset).split('\n')
  return `${before.length}:${(before.at(-1)?.length ?? 0) + 1}`
}

const parsed = new Map()

function componentOf(source, filename) {
  const known = parsed.get(filename)
  if (known?.source === source) return known.root
  const root = parse(source, { modern: true })
  parsed.set(filename, { source, root })
  return root
}

function templateRule(description, message, matches) {
  return {
    meta: { docs: { description } },
    create(context) {
      return {
        Program(program) {
          if (!context.filename.endsWith('.svelte')) return
          const source = readFileSync(context.filename, 'utf8')
          const root = componentOf(source, context.filename)
          if (!isFirstScript(source, root, context.sourceCode.text)) return
          const visit = (node) => {
            if (matches(node)) {
              context.report({
                loc: { start: program.loc.start, end: program.loc.start },
                message: `[${lineColumn(source, node.start)}] ${message}`,
              })
            }
            for (const child of childrenOf(node)) visit(child)
          }
          visit(root.fragment)
        },
      }
    },
  }
}

function isFirstScript(source, { module, instance }, text) {
  const [first] = [module, instance].filter(isNode).sort((a, b) => a.start - b.start)
  return first !== undefined && source.slice(first.start, first.end).includes(text)
}

function isInterpolatedStyle(attribute) {
  if (attribute.type !== 'Attribute' || attribute.name !== 'style') return false
  if (Array.isArray(attribute.value)) return attribute.value.some((part) => part.type !== 'Text')
  const expression = unwrap(attribute.value?.expression)
  return (
    (expression?.type === 'TemplateLiteral' && expression.expressions.length > 0) ||
    (expression?.type === 'BinaryExpression' && expression.operator === '+')
  )
}

const ELEMENTS = new Set(['RegularElement', 'SvelteElement'])

export default {
  meta: { name: 'kodama-svelte' },
  rules: {
    'no-state-write-in-effect': noStateWriteInEffect,
    'no-const-tag': templateRule(
      'Disallow the deprecated {@const} tag',
      'Use a declaration tag such as `{const x = $derived(...)}` instead of `{@const}`.',
      (node) => node.type === 'ConstTag',
    ),
    'no-class-directive': templateRule(
      'Disallow the class: directive',
      'Use `cn()` or an object in `class` instead of `class:`.',
      (node) => node.type === 'ClassDirective',
    ),
    'no-use-directive': templateRule(
      'Disallow the use: directive',
      'Use `{@attach}` instead of `use:`.',
      (node) => node.type === 'UseDirective',
    ),
    'no-interpolated-style': templateRule(
      'Disallow building the style attribute of an element from a string',
      'Use `style:` directives instead of an interpolated `style`.',
      (node) => ELEMENTS.has(node.type) && node.attributes.some(isInterpolatedStyle),
    ),
  },
}
