import { stackConfig, type StackPorts } from './playwright.shared.ts'

const suites = {
  smoke: {
    uiPort: 5174,
    agentsPort: 5187,
    fakePort: 4010,
    testMatch: 'smoke/installation.spec.ts',
  },
  full: {
    uiPort: 5177,
    agentsPort: 5190,
    fakePort: 4013,
    testMatch: 'full/**/*.spec.ts',
  },
  workspace: {
    uiPort: 5183,
    agentsPort: 5196,
    fakePort: 4019,
    testMatch: 'workspace/**/*.spec.ts',
  },
  random: {
    uiPort: 5175,
    agentsPort: 5188,
    fakePort: 4011,
    testMatch: 'random/random.spec.ts',
  },
  'connection-error': {
    uiPort: 5178,
    agentsPort: 5191,
    fakePort: 4014,
    testMatch: 'connection-error/**/*.spec.ts',
    agentsDown: true,
  },
  clock: {
    uiPort: 5180,
    agentsPort: 5193,
    fakePort: 4016,
    testMatch: 'clock/**/*.spec.ts',
    env: { KODAMA_E2E_CLOCK_RESTART: '1' },
  },
  'extract-origin': {
    uiPort: 5181,
    agentsPort: 5194,
    fakePort: 4017,
    testMatch: 'extract-origin/**/*.spec.ts',
    env: { KODAMA_E2E_EXTRACT_IDLE_DELAY_MS: '1000' },
  },
  'shared-origin': {
    uiPort: 5182,
    agentsPort: 5195,
    fakePort: 4018,
    testMatch: 'shared-origin/**/*.spec.ts',
  },
  'agent-rename': {
    uiPort: 5179,
    agentsPort: 5192,
    fakePort: 4015,
    testMatch: 'agent-rename/**/*.spec.ts',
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

export default stackConfig(requested, suites[requested])
