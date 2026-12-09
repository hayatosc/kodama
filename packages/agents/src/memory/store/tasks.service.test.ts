/**
 * Task progress checkpoints support optimistic updates, deterministic index sorting, and
 * consolidation archival after completion.
 *
 * @module
 */
import { describe, expect, it, vi } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { context, db } from '../../testing/memory.ts'
import { listMemoryLedgerByOp } from '../../testing/test-db.repository.ts'
import { TASK_ARCHIVE_DAYS, TASK_LIST_LIMIT } from '../tasks.ts'
import { appliedResult } from './statements.repository.ts'
import {
  curateTasks,
  listTaskProgress,
  readTaskProgress,
  visibleTasks,
  writeTaskProgress,
} from './tasks.service.ts'

const DAY = 24 * 60 * 60 * 1000

describe('task progress store', () => {
  it('creates, updates with CAS revisions, replays idempotently, and validates inputs', async () => {
    const agentId = uuidv7()
    const op = context(1_000)
    const first = await writeTaskProgress(db, op, {
      agentId,
      slug: 'deploy-v2',
      title: 'Deploy v2 rollout',
      status: 'in_progress',
      summary: 'Canary at 10%',
      body: 'Step 1 done. Step 2: check metrics.',
    })
    expect(first).toEqual({ status: 'applied', recordId: `${agentId}/deploy-v2`, replayed: false })

    const replay = await writeTaskProgress(db, op, {
      agentId,
      slug: 'deploy-v2',
      title: 'Ignored',
      status: 'completed',
      summary: 'Ignored',
      body: 'Ignored',
    })
    expect(replay.replayed).toBe(true)

    const staleOp = context(2_000)
    const stale = await writeTaskProgress(db, staleOp, {
      agentId,
      slug: 'deploy-v2',
      title: 'Deploy v2 rollout',
      status: 'blocked',
      summary: 'Waiting on approval',
      body: 'Stale revision check',
      revision: 9,
    })
    expect(stale.status).toBe('conflict')
    expect(await listMemoryLedgerByOp(db, { opId: staleOp.opId })).toMatchObject([
      { action: 'conflict', target: 'task', targetId: `${agentId}/deploy-v2` },
    ])

    const updated = await writeTaskProgress(db, context(3_000), {
      agentId,
      slug: 'deploy-v2',
      title: 'Deploy v2 rollout',
      status: 'blocked',
      summary: 'Waiting on approval',
      body: 'Need operator sign-off.',
      revision: 1,
    })
    expect(updated.status).toBe('applied')
    expect(await readTaskProgress(db, agentId, 'deploy-v2')).toMatchObject({
      status: 'blocked',
      revision: 2,
      summary: 'Waiting on approval',
    })

    await expect(
      writeTaskProgress(db, context(4_000), {
        agentId,
        slug: 'Bad Slug',
        title: 'Bad',
        status: 'in_progress',
        summary: 'Bad',
        body: 'Bad',
      }),
    ).rejects.toThrow('Invalid task slug')
  })

  it('replays a pre-batch conflict even after another writer creates the expected revision', async () => {
    const agentId = uuidv7()
    const task = {
      agentId,
      slug: 'deploy',
      title: 'Deploy',
      status: 'in_progress',
      summary: 'Deploying',
      body: 'Winner',
    } as const
    const op = context(1_000)
    const rejected = { ...task, revision: 1, body: 'Rejected' }
    const first = await writeTaskProgress(db, op, rejected)
    expect(first).toEqual({ status: 'conflict', reason: 'no_task', replayed: false })
    await writeTaskProgress(db, context(2_000), task)
    expect(await writeTaskProgress(db, op, rejected)).toEqual({ ...first, replayed: true })
    expect(await readTaskProgress(db, agentId, task.slug)).toMatchObject({
      body: 'Winner',
      revision: 1,
    })
    expect(await listMemoryLedgerByOp(db, { opId: op.opId })).toMatchObject([
      { action: 'conflict', target: 'task', detailJson: '{"reason":"no_task"}' },
    ])
  })

  it.each(['archive', 'create'] as const)(
    'replays the conflict when a concurrent %s commits before task_write',
    async (winner) => {
      const agentId = uuidv7()
      const slug = 'deploy-v2'
      const now = -40 * DAY
      const completed = {
        agentId,
        slug,
        title: 'Deploy v2',
        status: 'completed',
        summary: 'Done',
        body: 'Deployed.',
      } as const
      const pending = { ...completed, status: 'in_progress', body: 'Still deploying.' } as const
      const op = context(now)
      if (winner === 'archive') {
        await writeTaskProgress(db, context(now - (TASK_ARCHIVE_DAYS + 1) * DAY), completed)
      }

      const first = await writeTaskProgress(
        db,
        {
          ...op,
          beforeBatch: vi.fn<() => Promise<void>>().mockImplementationOnce(async () => {
            if (winner === 'archive') {
              expect(await curateTasks(db, 'archive-before-write', now)).toBe(1)
            } else {
              expect((await writeTaskProgress(db, context(now), completed)).status).toBe('applied')
            }
          }),
        },
        pending,
      )
      expect(first).toEqual({ status: 'conflict', reason: 'changed_during_write', replayed: false })
      expect(await writeTaskProgress(db, op, pending)).toEqual({ ...first, replayed: true })
      expect(await readTaskProgress(db, agentId, slug)).toMatchObject({
        body: completed.body,
        status: winner === 'archive' ? 'archived' : 'completed',
        revision: winner === 'archive' ? 2 : 1,
      })
      expect(await listMemoryLedgerByOp(db, { opId: op.opId })).toMatchObject([
        {
          action: 'conflict',
          target: 'task',
          targetId: `${agentId}/${slug}`,
          detailJson: '{"reason":"changed_during_write"}',
        },
      ])
    },
  )

  it.each(['reopen', 'archive'] as const)(
    'counts no new archive when a competing %s commits just before curation',
    async (winner) => {
      const agentId = uuidv7()
      const now = -40 * DAY
      const task = {
        agentId,
        slug: 'deploy',
        title: 'Deploy',
        status: 'completed',
        summary: 'Finished',
        body: 'Deployed.',
      } as const
      await writeTaskProgress(db, context(now - (TASK_ARCHIVE_DAYS + 1) * DAY), task)
      const batch = db.batch.bind(db)
      vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
        if (winner === 'archive') {
          expect(await curateTasks(db, 'winning-archive', now)).toBe(1)
        } else {
          expect(
            (
              await writeTaskProgress(db, context(now), {
                ...task,
                status: 'in_progress',
                revision: 1,
              })
            ).status,
          ).toBe('applied')
        }
        return batch(statements)
      })
      expect(await curateTasks(db, 'losing-archive', now)).toBe(0)
      expect(await readTaskProgress(db, agentId, task.slug)).toMatchObject({
        status: winner === 'reopen' ? 'in_progress' : 'archived',
        revision: 2,
      })
      const key = `${agentId}/${task.slug}`
      const opId = `curate-task:${key}@1`
      if (winner === 'reopen') {
        expect(await listMemoryLedgerByOp(db, { opId })).toMatchObject([
          {
            action: 'conflict',
            target: 'task',
            targetId: key,
            actor: 'consolidation',
            runId: 'losing-archive',
            detailJson: '{"reason":"changed_during_write"}',
          },
        ])
        expect(await appliedResult(db, opId)).toBeUndefined()
      } else {
        expect(await listMemoryLedgerByOp(db, { opId })).toMatchObject([
          { action: 'task_archived' },
        ])
      }
    },
  )

  it('orders active visibleTasks deterministically by slug and excludes completed/archived tasks', async () => {
    const agentId = uuidv7()
    for (let index = 0; index <= TASK_LIST_LIMIT; index++) {
      await writeTaskProgress(db, context(1_000 + index), {
        agentId,
        slug: `task-${String(index).padStart(2, '0')}`,
        title: `Task ${index}`,
        status: index % 2 === 0 ? 'in_progress' : 'blocked',
        summary: `Summary ${index}`,
        body: 'Body',
      })
    }
    await writeTaskProgress(db, context(2_000), {
      agentId,
      slug: 'done-task',
      title: 'Done',
      status: 'completed',
      summary: 'Finished',
      body: 'Done',
    })

    const visible = await visibleTasks(db, agentId)
    expect(visible).toHaveLength(TASK_LIST_LIMIT)
    expect(visible.map((t) => t.slug)).not.toContain('task-00')
    expect(visible.map((t) => t.slug)).not.toContain('done-task')
    expect(visible.map((t) => t.slug)).toEqual(
      visible.map((t) => t.slug).sort((a, b) => a.localeCompare(b)),
    )
  })

  it('archives completed tasks older than 30 days while keeping recent or active ones', async () => {
    const agentId = uuidv7()
    const now = Date.now()
    await writeTaskProgress(db, context(now - (TASK_ARCHIVE_DAYS + 2) * DAY), {
      agentId,
      slug: 'old-done',
      title: 'Old Done',
      status: 'completed',
      summary: 'Old',
      body: 'Old',
    })
    await writeTaskProgress(db, context(now - 5 * DAY), {
      agentId,
      slug: 'recent-done',
      title: 'Recent Done',
      status: 'completed',
      summary: 'Recent',
      body: 'Recent',
    })
    await writeTaskProgress(db, context(now - (TASK_ARCHIVE_DAYS + 5) * DAY), {
      agentId,
      slug: 'old-active',
      title: 'Still Going',
      status: 'in_progress',
      summary: 'Active',
      body: 'Active',
    })

    await curateTasks(db, 'curate-tasks', now)
    expect((await readTaskProgress(db, agentId, 'old-done'))?.status).toBe('archived')
    expect((await readTaskProgress(db, agentId, 'recent-done'))?.status).toBe('completed')
    expect((await readTaskProgress(db, agentId, 'old-active'))?.status).toBe('in_progress')
    expect((await listTaskProgress(db, agentId)).map((row) => row.slug)).not.toContain('old-done')
  })
})
