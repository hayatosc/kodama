/**
 * Browser end-to-end config. `KODAMA_E2E_SUITE` selects one isolated stack and its specs:
 * `smoke` (default, the CI gate), `full` (the comprehensive serial suite), `random` (seeded
 * journeys), or one of the edge suites that need a special stack shape. Every suite has its own
 * ports and state root; never run two suites concurrently against the same ports.
 *
 * @module
 */
import { stackConfig, type StackPorts } from './playwright.shared.ts'

const suites = {
  smoke: {
    uiPort: 5174,
    agentsPort: 5187,
    fakePort: 4010,
    stateSuffix: '.stack-state',
    testMatch: 'installation.spec.ts',
  },
  full: {
    uiPort: 5177,
    agentsPort: 5190,
    fakePort: 4013,
    stateSuffix: '.stack-state-full',
    testMatch: 'full/**/*.spec.ts',
  },
  random: {
    uiPort: 5175,
    agentsPort: 5188,
    fakePort: 4011,
    stateSuffix: '.stack-state-random',
    testMatch: 'random.spec.ts',
  },
  'connection-error': {
    uiPort: 5178,
    agentsPort: 5191,
    fakePort: 4014,
    stateSuffix: '.stack-state-connerr',
    testMatch: 'connection-error/**/*.spec.ts',
    agentsDown: true,
  },
  clock: {
    uiPort: 5180,
    agentsPort: 5193,
    fakePort: 4016,
    stateSuffix: '.stack-state-clock',
    testMatch: 'clock/**/*.spec.ts',
    env: { KODAMA_E2E_CLOCK_RESTART: '1' },
  },
  'extract-origin': {
    uiPort: 5181,
    agentsPort: 5194,
    fakePort: 4017,
    stateSuffix: '.stack-state-extract',
    testMatch: 'extract-origin/**/*.spec.ts',
    env: { KODAMA_E2E_EXTRACT_IDLE_DELAY_MS: '1000' },
  },
  'shared-origin': {
    uiPort: 5182,
    agentsPort: 5195,
    fakePort: 4018,
    stateSuffix: '.stack-state-shared',
    testMatch: 'shared-origin/**/*.spec.ts',
  },
  'slug-rename': {
    uiPort: 5179,
    agentsPort: 5192,
    fakePort: 4015,
    stateSuffix: '.stack-state-slugrename',
    testMatch: 'slug-rename/**/*.spec.ts',
  },
} satisfies Record<string, StackPorts>

export type Suite = keyof typeof suites

function isSuite(value: string): value is Suite {
  return Object.hasOwn(suites, value)
}

const requested = process.env.KODAMA_E2E_SUITE ?? 'smoke'
if (!isSuite(requested)) {
  throw new Error(
    `Unknown KODAMA_E2E_SUITE: ${requested} (expected ${Object.keys(suites).join(', ')})`,
  )
}

export default stackConfig(suites[requested])
