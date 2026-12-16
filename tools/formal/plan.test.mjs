/**
 * Path filter and command lock for the Quint CI manifest.
 *
 * The command list is the sequential job's argv. A change to samples, seeds,
 * or a historical invariant has to update this test on purpose.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { selectSpecs, specForPath } from './plan.mjs'
import { changedFiles, commandArgs } from './run.mjs'
import { specs } from './specs.mjs'

/** @type {Record<string, string[][]>} */
const commands = {
  'oauth-scope': [
    ['typecheck', 'tools/formal/oauth-scope/scope.qnt'],
    ['test', 'tools/formal/oauth-scope/scope.qnt', '--main', 'oauth_scope'],
    [
      'run',
      'tools/formal/oauth-scope/scope.qnt',
      '--main',
      'oauth_scope',
      '--backend',
      'rust',
      '--max-samples',
      '200',
      '--max-steps',
      '8',
      '--seed',
      '1',
    ],
    [
      'run',
      'tools/formal/oauth-scope/scope.qnt',
      '--main',
      'oauth_scope_historical',
      '--backend',
      'rust',
      '--max-samples',
      '200',
      '--max-steps',
      '8',
      '--seed',
      '1',
      '--invariant',
      'paddingIsNotEscalation',
    ],
  ],
  'oauth-refresh': [
    ['typecheck', 'tools/formal/oauth-refresh/refresh.qnt'],
    ['test', 'tools/formal/oauth-refresh/refresh.qnt', '--main', 'oauth_refresh'],
    [
      'run',
      'tools/formal/oauth-refresh/refresh.qnt',
      '--main',
      'oauth_refresh',
      '--backend',
      'rust',
      '--max-samples',
      '400',
      '--max-steps',
      '12',
      '--seed',
      '1',
    ],
    [
      'run',
      'tools/formal/oauth-refresh/refresh.qnt',
      '--main',
      'oauth_refresh_unfenced',
      '--backend',
      'rust',
      '--max-samples',
      '200',
      '--max-steps',
      '8',
      '--seed',
      '1',
      '--invariant',
      'terminalClearsLease',
    ],
  ],
  'oauth-callback': [
    ['typecheck', 'tools/formal/oauth-callback/callback.qnt'],
    ['test', 'tools/formal/oauth-callback/callback.qnt'],
    [
      'run',
      'tools/formal/oauth-callback/callback.qnt',
      '--backend',
      'rust',
      '--max-samples',
      '400',
      '--max-steps',
      '10',
      '--seed',
      '1',
    ],
  ],
  'subscription-login': [
    ['typecheck', 'tools/formal/subscription-login/login.qnt'],
    ['test', 'tools/formal/subscription-login/login.qnt', '--main', 'subscription_login'],
    [
      'run',
      'tools/formal/subscription-login/login.qnt',
      '--main',
      'subscription_login',
      '--backend',
      'rust',
      '--max-samples',
      '400',
      '--max-steps',
      '12',
      '--seed',
      '1',
    ],
    [
      'run',
      'tools/formal/subscription-login/login.qnt',
      '--main',
      'subscription_login_historical',
      '--backend',
      'rust',
      '--max-samples',
      '400',
      '--max-steps',
      '12',
      '--seed',
      '1',
      '--invariant',
      'oneSpentPost',
    ],
    [
      'run',
      'tools/formal/subscription-login/login.qnt',
      '--main',
      'subscription_login_historical',
      '--backend',
      'rust',
      '--max-samples',
      '400',
      '--max-steps',
      '12',
      '--seed',
      '1',
      '--invariant',
      'sealOrAbandonFollowsSend',
    ],
  ],
  approval: [
    ['typecheck', 'tools/formal/approval/approval.qnt'],
    ['test', 'tools/formal/approval/approval.qnt', '--main', 'approval'],
    [
      'run',
      'tools/formal/approval/approval.qnt',
      '--main',
      'approval',
      '--backend',
      'rust',
      '--max-samples',
      '400',
      '--max-steps',
      '8',
      '--seed',
      '1',
    ],
    [
      'run',
      'tools/formal/approval/approval.qnt',
      '--main',
      'approval_ungranted',
      '--backend',
      'rust',
      '--max-samples',
      '200',
      '--max-steps',
      '6',
      '--seed',
      '1',
      '--invariant',
      'grantedConsume',
    ],
  ],
  alarm: [
    ['typecheck', 'tools/formal/alarm/alarm.qnt'],
    ['test', 'tools/formal/alarm/alarm.qnt', '--main', 'alarm'],
    [
      'run',
      'tools/formal/alarm/alarm.qnt',
      '--main',
      'alarm',
      '--backend',
      'rust',
      '--max-samples',
      '400',
      '--max-steps',
      '8',
      '--seed',
      '1',
    ],
    [
      'run',
      'tools/formal/alarm/alarm.qnt',
      '--main',
      'alarm_dropping',
      '--backend',
      'rust',
      '--max-samples',
      '200',
      '--max-steps',
      '8',
      '--seed',
      '1',
      '--invariant',
      'survivorMeansPending',
    ],
  ],
  'mcp-call': [
    ['typecheck', 'tools/formal/mcp-call/call.qnt'],
    ['test', 'tools/formal/mcp-call/call.qnt', '--main', 'mcp_call'],
    [
      'run',
      'tools/formal/mcp-call/call.qnt',
      '--main',
      'mcp_call',
      '--backend',
      'rust',
      '--max-samples',
      '400',
      '--max-steps',
      '8',
      '--seed',
      '1',
    ],
    [
      'run',
      'tools/formal/mcp-call/call.qnt',
      '--main',
      'mcp_call_ungranted',
      '--backend',
      'rust',
      '--max-samples',
      '200',
      '--max-steps',
      '6',
      '--seed',
      '1',
      '--invariant',
      'noUngrantedCall',
    ],
  ],
  'refresh-await': [
    ['typecheck', 'tools/formal/refresh-await/await.qnt'],
    ['test', 'tools/formal/refresh-await/await.qnt', '--main', 'refresh_await'],
    [
      'run',
      'tools/formal/refresh-await/await.qnt',
      '--main',
      'refresh_await',
      '--backend',
      'rust',
      '--max-samples',
      '400',
      '--max-steps',
      '8',
      '--seed',
      '1',
    ],
    [
      'run',
      'tools/formal/refresh-await/await.qnt',
      '--main',
      'refresh_await_ignoring',
      '--backend',
      'rust',
      '--max-samples',
      '200',
      '--max-steps',
      '8',
      '--seed',
      '1',
      '--invariant',
      'revokedStays',
    ],
  ],
  'approval-await': [
    ['typecheck', 'tools/formal/approval-await/await.qnt'],
    ['test', 'tools/formal/approval-await/await.qnt', '--main', 'approval_await'],
    [
      'run',
      'tools/formal/approval-await/await.qnt',
      '--main',
      'approval_await',
      '--backend',
      'rust',
      '--max-samples',
      '400',
      '--max-steps',
      '8',
      '--seed',
      '1',
    ],
    [
      'run',
      'tools/formal/approval-await/await.qnt',
      '--main',
      'approval_await_split',
      '--backend',
      'rust',
      '--max-samples',
      '200',
      '--max-steps',
      '8',
      '--seed',
      '1',
      '--invariant',
      'approvedWasFresh',
    ],
  ],
  'inbox-await': [
    ['typecheck', 'tools/formal/inbox-await/await.qnt'],
    ['test', 'tools/formal/inbox-await/await.qnt', '--main', 'inbox_await'],
    [
      'run',
      'tools/formal/inbox-await/await.qnt',
      '--main',
      'inbox_await',
      '--backend',
      'rust',
      '--max-samples',
      '400',
      '--max-steps',
      '8',
      '--seed',
      '1',
    ],
    [
      'run',
      'tools/formal/inbox-await/await.qnt',
      '--main',
      'inbox_await_unfenced',
      '--backend',
      'rust',
      '--max-samples',
      '200',
      '--max-steps',
      '8',
      '--seed',
      '1',
      '--invariant',
      'heldWhileAwaiting',
    ],
  ],
}

void test('manifest commands match the sequential Quint job', () => {
  assert.deepEqual(
    specs.map((spec) => spec.name),
    Object.keys(commands),
  )
  for (const spec of specs) {
    assert.deepEqual(
      spec.steps.map((step) => commandArgs(spec, step)),
      commands[spec.name],
    )
    assert.ok(spec.file.startsWith(`tools/formal/${spec.name}/`))
  }
})

void test('a pull request runs only the specs it touches', () => {
  assert.deepEqual(selectSpecs('pull_request', ['tools/formal/alarm/alarm.qnt']).specs, ['alarm'])
  assert.deepEqual(
    selectSpecs('pull_request', [
      'tools/formal/alarm/README.md',
      'tools/formal/oauth-scope/scope.qnt',
    ]).specs,
    ['oauth-scope', 'alarm'],
  )
  assert.equal(specForPath('packages/agents/src/testing/itf-traces/approval.json'), 'approval')
  assert.equal(
    specForPath('packages/agents/src/testing/itf-traces/approval-await.json'),
    'approval-await',
  )
  assert.equal(
    specForPath('packages/agents/src/testing/itf-traces/oauth-scope-historical.json'),
    'oauth-scope',
  )
  assert.deepEqual(
    selectSpecs('pull_request', [
      'packages/agents/src/testing/itf-traces/oauth-scope-historical.json',
    ]).specs,
    ['oauth-scope'],
  )
})

void test('shared files, SQL, and the workflow run every spec', () => {
  const every = specs.map((spec) => spec.name)
  const shared = [
    'packages/agents/sql/management/migrations/0001_init.sql',
    'tools/formal/alarm/note.sql',
    '.github/workflows/ci.yml',
    '.github/actions/setup/action.yml',
    'tools/formal/run.mjs',
    'tools/formal/specs.mjs',
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'mise.toml',
    'packages/agents/package.json',
    'packages/agents/src/testing/itf.ts',
    'packages/agents/src/testing/itf-traces.test.ts',
    'packages/agents/src/testing/itf-traces/not-a-spec.json',
  ]
  for (const file of shared) {
    assert.deepEqual(selectSpecs('pull_request', [file, 'packages/ui/src/app.svelte']).specs, every)
  }
})

void test('an unrelated pull request runs no specs', () => {
  const selection = selectSpecs('pull_request', [
    'packages/ui/src/app.svelte',
    'packages/agents/src/credentials/subscription-login.ts',
    'docs/credentials.md',
  ])
  assert.deepEqual(selection, { specs: [], empty: true })
})

void test('push and the nightly schedule run every spec', () => {
  const every = specs.map((spec) => spec.name)
  assert.deepEqual(selectSpecs('push', ['packages/ui/src/app.svelte']).specs, every)
  assert.deepEqual(selectSpecs('schedule', []).specs, every)
  assert.equal(selectSpecs('schedule', []).empty, false)
})

void test('a pull request behind its base diffs only its own commits', () => {
  const directory = mkdtempSync(join(tmpdir(), 'quint-plan-'))
  const git = (args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' })
  git(['init', '-q', '-b', 'main'])
  git(['config', 'user.email', 'quint-plan@example.com'])
  git(['config', 'user.name', 'quint-plan'])
  writeFileSync(join(directory, 'shared.sql'), 'select 1;\n')
  git(['add', 'shared.sql'])
  git(['commit', '-q', '-m', 'base'])
  git(['checkout', '-q', '-b', 'pr'])
  writeFileSync(join(directory, 'alarm.qnt'), 'module alarm {}\n')
  git(['add', 'alarm.qnt'])
  git(['commit', '-q', '-m', 'spec'])
  git(['checkout', '-q', 'main'])
  writeFileSync(join(directory, 'shared.sql'), 'select 2;\n')
  git(['add', 'shared.sql'])
  git(['commit', '-q', '-m', 'main moves'])
  const base = git(['rev-parse', 'HEAD']).trim()
  git(['checkout', '-q', 'pr'])
  try {
    assert.deepEqual(changedFiles(base, directory), ['alarm.qnt'])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
