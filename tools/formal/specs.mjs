/**
 * Specs the Quint CI runs, and the exact commands the sequential job used.
 *
 * Sample counts stay as they were. On the main run of 2026-12-09 the Rust
 * simulator finished in 20–80ms; each `quint` process cost about 0.7s of
 * startup. Shrinking `--max-samples` would not move the job.
 *
 * A `violates` step is a separate `quint run`. One run reports a single
 * violation, so two invariants of a historical module need two steps.
 */

/** @typedef {'typecheck' | 'test' | 'run' | 'violates'} StepKind */

/**
 * @typedef {object} Step
 * @property {StepKind} kind
 * @property {string} [main]
 * @property {string} [invariant]
 * @property {number} [maxSamples]
 * @property {number} [maxSteps]
 * @property {number} [seed]
 */

/**
 * @typedef {object} Spec
 * @property {string} name
 * @property {string} file
 * @property {Step[]} steps
 */

/** @type {Spec[]} */
export const specs = [
  {
    name: 'oauth-scope',
    file: 'tools/formal/oauth-scope/scope.qnt',
    steps: [
      { kind: 'typecheck' },
      { kind: 'test', main: 'oauth_scope' },
      { kind: 'run', main: 'oauth_scope', maxSamples: 200, maxSteps: 8, seed: 1 },
      {
        kind: 'violates',
        main: 'oauth_scope_historical',
        invariant: 'paddingIsNotEscalation',
        maxSamples: 200,
        maxSteps: 8,
        seed: 1,
      },
    ],
  },
  {
    name: 'oauth-refresh',
    file: 'tools/formal/oauth-refresh/refresh.qnt',
    steps: [
      { kind: 'typecheck' },
      { kind: 'test', main: 'oauth_refresh' },
      { kind: 'run', main: 'oauth_refresh', maxSamples: 400, maxSteps: 12, seed: 1 },
      {
        kind: 'violates',
        main: 'oauth_refresh_unfenced',
        invariant: 'terminalClearsLease',
        maxSamples: 200,
        maxSteps: 8,
        seed: 1,
      },
    ],
  },
  {
    name: 'oauth-callback',
    file: 'tools/formal/oauth-callback/callback.qnt',
    steps: [
      { kind: 'typecheck' },
      { kind: 'test' },
      { kind: 'run', maxSamples: 400, maxSteps: 10, seed: 1 },
    ],
  },
  {
    name: 'subscription-login',
    file: 'tools/formal/subscription-login/login.qnt',
    steps: [
      { kind: 'typecheck' },
      { kind: 'test', main: 'subscription_login' },
      { kind: 'run', main: 'subscription_login', maxSamples: 400, maxSteps: 12, seed: 1 },
      {
        kind: 'violates',
        main: 'subscription_login_historical',
        invariant: 'oneSpentPost',
        maxSamples: 400,
        maxSteps: 12,
        seed: 1,
      },
      {
        kind: 'violates',
        main: 'subscription_login_historical',
        invariant: 'sealOrAbandonFollowsSend',
        maxSamples: 400,
        maxSteps: 12,
        seed: 1,
      },
    ],
  },
  {
    name: 'approval',
    file: 'tools/formal/approval/approval.qnt',
    steps: [
      { kind: 'typecheck' },
      { kind: 'test', main: 'approval' },
      { kind: 'run', main: 'approval', maxSamples: 400, maxSteps: 8, seed: 1 },
      {
        kind: 'violates',
        main: 'approval_ungranted',
        invariant: 'grantedConsume',
        maxSamples: 200,
        maxSteps: 6,
        seed: 1,
      },
    ],
  },
  {
    name: 'alarm',
    file: 'tools/formal/alarm/alarm.qnt',
    steps: [
      { kind: 'typecheck' },
      { kind: 'test', main: 'alarm' },
      { kind: 'run', main: 'alarm', maxSamples: 400, maxSteps: 8, seed: 1 },
      {
        kind: 'violates',
        main: 'alarm_dropping',
        invariant: 'survivorMeansPending',
        maxSamples: 200,
        maxSteps: 8,
        seed: 1,
      },
    ],
  },
  {
    name: 'mcp-call',
    file: 'tools/formal/mcp-call/call.qnt',
    steps: [
      { kind: 'typecheck' },
      { kind: 'test', main: 'mcp_call' },
      { kind: 'run', main: 'mcp_call', maxSamples: 400, maxSteps: 8, seed: 1 },
      {
        kind: 'violates',
        main: 'mcp_call_ungranted',
        invariant: 'noUngrantedCall',
        maxSamples: 200,
        maxSteps: 6,
        seed: 1,
      },
    ],
  },
  {
    name: 'refresh-await',
    file: 'tools/formal/refresh-await/await.qnt',
    steps: [
      { kind: 'typecheck' },
      { kind: 'test', main: 'refresh_await' },
      { kind: 'run', main: 'refresh_await', maxSamples: 400, maxSteps: 8, seed: 1 },
      {
        kind: 'violates',
        main: 'refresh_await_ignoring',
        invariant: 'revokedStays',
        maxSamples: 200,
        maxSteps: 8,
        seed: 1,
      },
    ],
  },
  {
    name: 'approval-await',
    file: 'tools/formal/approval-await/await.qnt',
    steps: [
      { kind: 'typecheck' },
      { kind: 'test', main: 'approval_await' },
      { kind: 'run', main: 'approval_await', maxSamples: 400, maxSteps: 8, seed: 1 },
      {
        kind: 'violates',
        main: 'approval_await_split',
        invariant: 'approvedWasFresh',
        maxSamples: 200,
        maxSteps: 8,
        seed: 1,
      },
    ],
  },
  {
    name: 'inbox-await',
    file: 'tools/formal/inbox-await/await.qnt',
    steps: [
      { kind: 'typecheck' },
      { kind: 'test', main: 'inbox_await' },
      { kind: 'run', main: 'inbox_await', maxSamples: 400, maxSteps: 8, seed: 1 },
      {
        kind: 'violates',
        main: 'inbox_await_unfenced',
        invariant: 'heldWhileAwaiting',
        maxSamples: 200,
        maxSteps: 8,
        seed: 1,
      },
    ],
  },
]
