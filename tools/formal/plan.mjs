/**
 * Chooses which Quint specs a CI event runs.
 *
 * Push to main and the nightly schedule run every spec. A pull request runs
 * the specs it touches. Any SQL file, the CI workflow, the setup action, the
 * Quint toolchain pins, the ITF harness, or a file under `tools/formal/` that
 * is not inside one spec directory runs every spec.
 */

import { specs } from './specs.mjs'

const traceDir = 'packages/agents/src/testing/itf-traces/'

/**
 * @param {string} file
 * @returns {boolean}
 */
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

/**
 * Spec directory prefix, with the trailing slash so `approval` does not
 * swallow `approval-await`.
 *
 * @param {string} name
 * @returns {string}
 */
export function specDir(name) {
  return `tools/formal/${name}/`
}

/**
 * @param {string} file
 * @returns {string | null | undefined} A spec name, `null` when the file is
 * formal-related but not one spec, or `undefined` when it is unrelated.
 */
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

/**
 * @param {string} event GitHub `github.event_name`.
 * @param {readonly string[]} files Paths changed on a pull request.
 * @returns {{ specs: string[], empty: boolean }}
 */
export function selectSpecs(event, files) {
  const every = specs.map((spec) => spec.name)
  if (event !== 'pull_request') return { specs: every, empty: false }
  /** @type {Set<string>} */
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
