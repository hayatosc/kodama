import { specs } from './specs.mjs'

const traceDir = 'packages/agents/src/testing/itf-traces/'

export function forcesAll(file) {
  if (file.endsWith('.sql')) return true
  if (file.startsWith('.github/workflows/') || file.startsWith('.github/actions/')) return true
  if (
    file === 'package.json' ||
    file === 'pnpm-lock.yaml' ||
    file === 'pnpm-workspace.yaml' ||
    file === 'mise.toml' ||
    file === 'packages/agents/package.json'
  ) {
    return true
  }
  if (
    file === 'packages/agents/src/testing/itf.ts' ||
    file === 'packages/agents/src/testing/itf-traces.test.ts'
  ) {
    return true
  }
  return false
}

export function specDir(name) {
  return `tools/formal/${name}/`
}

export function specForPath(file) {
  const byLength = [...specs].sort((left, right) => right.name.length - left.name.length)
  for (const spec of byLength) {
    if (file.startsWith(specDir(spec.name))) return spec.name
  }
  if (file.startsWith('tools/formal/')) return null
  if (file.startsWith(traceDir) && file.endsWith('.json')) {
    const base = file.slice(traceDir.length, -'.json'.length)
    for (const spec of byLength) {
      if (base === spec.name || base.startsWith(`${spec.name}-`)) return spec.name
    }
    return null
  }
  return undefined
}

export function selectSpecs(event, files) {
  const every = specs.map((spec) => spec.name)
  if (event !== 'pull_request') return { specs: every, empty: false }
  const selected = new Set()
  for (const file of files) {
    if (forcesAll(file)) return { specs: every, empty: false }
    const match = specForPath(file)
    if (match === null) return { specs: every, empty: false }
    if (match !== undefined) selected.add(match)
  }
  const chosen = every.filter((name) => selected.has(name))
  return { specs: chosen, empty: chosen.length === 0 }
}
