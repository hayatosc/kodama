/**
 * Runs one Quint spec the way CI used to, in its own process.
 *
 * `node tools/formal/run.mjs plan` prints the spec matrix for GitHub Actions.
 * `node tools/formal/run.mjs run <spec>` runs that spec. `run --all` runs
 * every spec one after another, for a local check of the full set.
 */

import { execFile, execFileSync } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { selectSpecs } from './plan.mjs'
import { specs } from './specs.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

/**
 * @param {import('./specs.mjs').Spec} spec
 * @param {import('./specs.mjs').Step} step
 * @returns {string[]}
 */
export function commandArgs(spec, step) {
  if (step.kind === 'typecheck') return ['typecheck', spec.file]
  if (step.kind === 'test') {
    const args = ['test', spec.file]
    if (step.main !== undefined) args.push('--main', step.main)
    return args
  }
  const args = ['run', spec.file]
  if (step.main !== undefined) args.push('--main', step.main)
  args.push(
    '--backend',
    'rust',
    '--max-samples',
    String(step.maxSamples),
    '--max-steps',
    String(step.maxSteps),
    '--seed',
    String(step.seed),
  )
  if (step.kind === 'violates') {
    if (step.invariant === undefined) throw new Error(`${spec.name} violates step has no invariant`)
    args.push('--invariant', step.invariant)
  }
  return args
}

/**
 * @param {string[]} args
 * @returns {Promise<{ code: number, output: string }>}
 */
function quint(args) {
  const binary = join(root, 'node_modules/.bin/quint')
  return new Promise((resolve) => {
    execFile(binary, args, { cwd: root, encoding: 'utf8' }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1
      resolve({ code, output: `${stdout}${stderr}` })
    })
  })
}

function requireEvaluator() {
  const require = createRequire(join(root, 'package.json'))
  const loaded = require('@informalsystems/quint/dist/src/rust/binaryManager.js')
  const version = loaded.QUINT_EVALUATOR_VERSION
  if (typeof version !== 'string' || version.length === 0) {
    throw new Error('QUINT_EVALUATOR_VERSION is missing')
  }
  const dest = join(homedir(), '.quint', `rust-evaluator-${version}`, 'quint_evaluator')
  try {
    accessSync(dest, constants.X_OK)
  } catch {
    throw new Error(`Quint evaluator ${version} was not installed at ${dest}`)
  }
}

/**
 * @param {import('./specs.mjs').Spec} spec
 * @returns {Promise<boolean>}
 */
export async function runSpec(spec) {
  let ok = true
  for (const step of spec.steps) {
    const args = commandArgs(spec, step)
    const started = performance.now()
    const result = await quint(args)
    const ms = Math.round(performance.now() - started)
    const label = step.kind === 'violates' ? `violates ${step.invariant}` : step.kind
    process.stdout.write(result.output)
    if (!result.output.endsWith('\n') && result.output.length > 0) process.stdout.write('\n')
    console.log(`quint-ci ${spec.name} ${label} ${ms}ms exit ${result.code}`)
    const violated = result.code === 1 && result.output.includes('Invariant violated')
    if (step.kind === 'violates' && !violated) {
      console.error(
        `expected ${step.invariant} to be violated (exit 1 and 'Invariant violated'), got ${result.code}`,
      )
      ok = false
      break
    }
    if (step.kind !== 'violates' && result.code !== 0) {
      console.error(`${spec.name} ${label} failed with exit ${result.code}`)
      ok = false
      break
    }
  }
  return ok
}

/**
 * Files this commit changed relative to `base`. The three-dot diff starts at
 * the merge base, so commits that landed on the base branch after the fork
 * are not treated as changes in the pull request.
 *
 * @param {string} base
 * @param {string} [cwd]
 * @returns {string[]}
 */
export function changedFiles(base, cwd = root) {
  if (!/^[0-9a-f]{40}$/.test(base)) {
    throw new Error(`Refusing to diff against an unexpected base: ${base}`)
  }
  const output = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], {
    cwd,
    encoding: 'utf8',
  })
  return output.split('\n').filter((line) => line.length > 0)
}

function writePlan() {
  const event = process.env.QUINT_EVENT ?? ''
  if (event.length === 0) throw new Error('QUINT_EVENT is required')
  const files = event === 'pull_request' ? changedFiles(process.env.QUINT_BASE_SHA ?? '') : []
  const selection = selectSpecs(event, files)
  console.error(`quint plan: ${selection.specs.length} spec(s)${selection.empty ? ' (skip)' : ''}`)
  process.stdout.write(`specs=${JSON.stringify(selection.specs)}\n`)
  process.stdout.write(`empty=${selection.empty ? 'true' : 'false'}\n`)
}

async function main() {
  const [command, target] = process.argv.slice(2)
  if (command === 'plan') {
    writePlan()
    return
  }
  if (command === 'run') {
    requireEvaluator()
    const chosen = target === '--all' ? specs : specs.filter((spec) => spec.name === target)
    if (chosen.length === 0) {
      throw new Error(
        `Unknown spec '${target ?? ''}'. Known: ${specs.map((spec) => spec.name).join(', ')}`,
      )
    }
    let ok = true
    for (const spec of chosen) {
      if (!(await runSpec(spec))) ok = false
    }
    if (!ok) process.exitCode = 1
    return
  }
  throw new Error('Usage: node tools/formal/run.mjs <plan|run> [spec|--all]')
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
