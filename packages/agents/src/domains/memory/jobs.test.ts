import { assume, gen, propTest, property } from '../../testing/property.ts'
import { expect, it } from 'vite-plus/test'
import { jobId, parseMemoryJob, workspaceExtractionJobs } from './jobs.ts'
import type { MemoryJob } from './jobs.ts'

const agentId = gen.constantFrom(
  '00000000-0000-7000-8000-000000000001',
  '00000000-0000-7000-8000-000000000002',
)
const entry = gen.int({ min: 0, max: 3 })

const job = gen.oneOf([
  gen.record({
    kind: gen.constant('remember'),
    sourceAgentId: agentId,
    content: gen.constantFrom('x', 'y'),
    sourceEntries: gen.record({ from: entry, to: entry }),
  }),
  gen.record({
    kind: gen.constant('extract'),
    sourceAgentId: agentId,
    afterEntry: entry,
    throughEntry: gen.option(entry),
  }),
  gen.record({
    kind: gen.constant('consolidate'),
    scope: gen.constantFrom('shared:space', 'agent:00000000-0000-7000-8000-000000000001'),
    day: gen.constantFrom('2026-01-01', '2026-01-02'),
  }),
])

type DrawnJob =
  | {
      kind: 'remember'
      sourceAgentId: string
      content: string
      sourceEntries: { from: number; to: number }
    }
  | { kind: 'extract'; sourceAgentId: string; afterEntry: number; throughEntry: number | null }
  | { kind: 'consolidate'; scope: string; day: string }

function valid(value: DrawnJob): MemoryJob {
  if (value.kind === 'extract' && value.throughEntry === null) {
    return parseMemoryJob({
      kind: 'extract',
      sourceAgentId: value.sourceAgentId,
      afterEntry: value.afterEntry,
    })
  }
  return parseMemoryJob(value)
}

it('remember jobs differing only in sourceEntries.to have different ids', async () => {
  const base: MemoryJob = {
    kind: 'remember',
    sourceAgentId: '00000000-0000-7000-8000-000000000001',
    content: 'x',
    sourceEntries: { from: 1, to: 1 },
  }
  const other: MemoryJob = { ...base, sourceEntries: { from: 1, to: 2 } }
  expect(await jobId(other)).not.toBe(await jobId(base))
})

propTest(
  'jobId is deterministic',
  property(job, async (value) => {
    const parsed = valid(value)
    expect(await jobId(parsed)).toBe(await jobId(parsed))
  }),
)

propTest(
  'different jobs have different ids',
  property(job, job, async (first, second) => {
    const a = valid(first)
    const b = valid(second)
    assume(JSON.stringify(a) !== JSON.stringify(b))
    expect(await jobId(a)).not.toBe(await jobId(b))
  }),
)

it('keeps workspace and agent extraction jobs distinct for the same id', async () => {
  const id = '00000000-0000-7000-8000-000000000001'
  const agent = parseMemoryJob({
    kind: 'extract',
    sourceAgentId: id,
    afterEntry: 0,
    throughEntry: 2,
  })
  const workspace = parseMemoryJob({
    kind: 'extract',
    sourceKind: 'workspace',
    sourceWorkspaceId: id,
    afterEntry: 0,
    throughEntry: 2,
  })
  expect(workspaceExtractionJobs(id, 0, 2)).toEqual([workspace])
  expect(await jobId(workspace)).not.toBe(await jobId(agent))
})
