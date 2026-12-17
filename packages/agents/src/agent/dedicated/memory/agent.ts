import type { AgentChange, Harness, HarnessOptions } from '@earendil-works/pi-durable'
import type { AlarmPurpose } from '../../runtime/alarms.ts'
import { setAlarm } from '../../runtime/alarms.ts'
import { Agent } from '../../agent.ts'
import { coalescingRunner } from '../../../lib/serial.ts'
import type { DeclinedJobs, JobStatus } from '../../../memory/jobs.ts'
import type { EntryPage } from '../../../memory/transcript.ts'
import type {
  AgentConfig,
  AgentSettings,
  SendMessageRequest,
  SendMessageResponse,
} from '../../../protocol.ts'
import { memoryAgentChange, memoryAgentConfig, memoryHarnessOptions } from './config.ts'
import { declineJobsOf, jobStatus, runningJob } from '../../local-db/memory-jobs.repository.ts'
import {
  consolidate,
  drainJobs,
  enqueueJob,
  HEARTBEAT_MS,
  stopJobAbout,
  stopOverdueJob,
} from './runner.ts'
import type { MemoryAgentContext } from './runner.ts'

export class MemoryAgent extends Agent {
  readonly #jobs = coalescingRunner(() => drainJobs(this.#context()), 'Memory job runner failed')

  #context(): MemoryAgentContext {
    return {
      env: this.env,
      storage: this.ctx.storage,
      harness: () => this.harness(),
      local: () => this.local(),
      admit: (draft) => this.admit(draft),
      prune: () => this.prune(),
    }
  }

  protected override harnessOptions(): HarnessOptions {
    return memoryHarnessOptions(
      this.env,
      async () => runningJob(await this.local()),
      this.ctx.storage,
      this.refusal(),
      this.credentialStore(),
    )
  }

  protected override defaultConfig(): AgentConfig {
    return memoryAgentConfig(this.env)
  }

  protected override async prepare(_harness: Harness): Promise<void> {
    this.#jobs.start()
  }

  protected override configChange(settings: AgentSettings): AgentChange {
    return memoryAgentChange(settings)
  }

  protected override async prepareMemory(_settings: AgentSettings): Promise<void> {}

  protected override async onIdle(): Promise<void> {}

  protected override async onAlarm(purpose: AlarmPurpose): Promise<void> {
    if (purpose === 'jobs' && this.#jobs.running()) {
      await setAlarm(this.ctx.storage, 'jobs', Date.now() + HEARTBEAT_MS)
      await stopOverdueJob(this.#context(), Date.now())
    }
    this.#jobs.start()
  }

  protected override archivesPrunedEntries(): boolean {
    return false
  }

  protected override onSendMessage(_request: SendMessageRequest): Promise<never> {
    return Promise.reject(new Error('The memory agent takes no chat input; use enqueue'))
  }

  protected override onSend(_request: SendMessageRequest): Promise<ReadableStream<Uint8Array>> {
    return Promise.reject(new Error('The memory agent takes no chat input; use enqueue'))
  }

  protected override onSendTo(
    _agentId: string,
    _request: SendMessageRequest,
  ): Promise<SendMessageResponse> {
    return Promise.reject(new Error('The memory agent does not message other agents'))
  }

  protected override onReadEntries(_request: { after: number; limit: number }): Promise<EntryPage> {
    return Promise.reject(new Error('The memory agent has no entries to extract'))
  }

  protected override onMemoryChanged(): Promise<void> {
    return Promise.reject(new Error('The memory agent keeps no memory of its own'))
  }

  protected override async onEnqueue(job: unknown): Promise<JobStatus> {
    const status = await enqueueJob(this.#context(), job)
    this.#jobs.start()
    return status
  }

  protected override async onJobStatus(
    jobId: string,
    rememberOwner?: string,
  ): Promise<JobStatus | undefined> {
    return jobStatus(await this.local(), jobId, rememberOwner)
  }

  protected override async onDeclineMemoryJobsOf(agentId: string): Promise<DeclinedJobs> {
    const declined = declineJobsOf(await this.local(), agentId)
    return { declined, running: await stopJobAbout(this.#context(), agentId) }
  }

  protected override onConsolidate(now: number): Promise<{ scopes: number }> {
    return consolidate(this.#context(), now, (job) => this.enqueue(job))
  }
}
