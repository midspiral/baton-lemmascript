/**
 * Async LeaseQ Broker — thin production runtime over the LemmaScript-verified
 * unbounded core (`src/queue.ts`) and injectable async storage/clock/sink seams.
 */

import {
  cancelJob,
  canAcceptToken,
  completeJob,
  expireOrFailJob,
  findByKey,
  issueLease,
  jobConservation,
  pickNextReady,
  reclaimExpired,
  renewLease,
  type Job,
} from "./queue.js";
import type { AsyncEffectSink, AsyncJobStore, BrokerSnapshot, Clock, CommittedEffect } from "./store.js";

export interface LeaseHandle {
  worker: string;
  jobId: number;
  token: number;
}

export interface BrokerConfig {
  leaseTtl: number;
  retryBackoff: number;
  maxAttempts: number;
}

export class JobBroker {
  constructor(
    private readonly store: AsyncJobStore,
    private readonly sink: AsyncEffectSink,
    private readonly clock: Clock,
    private readonly config: BrokerConfig = { leaseTtl: 2, retryBackoff: 1, maxAttempts: 2 },
  ) {}

  /** Idempotently enqueue a job by deduplication `key`. */
  async enqueue(key: string, priority: number): Promise<{ job: Job; deduplicated: boolean }> {
    return this.store.transaction<{ job: Job; deduplicated: boolean }>(async (state) => {
      const existing = findByKey(state.jobs, key);
      if (existing >= 0) {
        return { next: state, result: { job: state.jobs[existing], deduplicated: true } };
      }
      const job: Job = {
        id: state.nextJobId,
        key,
        priority,
        visibleAt: this.clock.now(),
        attempts: 0,
        maxAttempts: this.config.maxAttempts,
        status: "ready",
        worker: "",
        leaseUntil: 0,
        token: 0,
      };
      const next: BrokerSnapshot = {
        nextJobId: state.nextJobId + 1,
        nextToken: state.nextToken,
        jobs: [...state.jobs, job],
      };
      return { next, result: { job, deduplicated: false } };
    });
  }

  /** Claim the highest-priority eligible job for `worker`, issuing a fresh fencing token. */
  async claim(worker: string): Promise<LeaseHandle | null> {
    return this.store.transaction(async (state) => {
      const now = this.clock.now();
      const idx = pickNextReady(state.jobs, now);
      if (idx === -1) return { next: state, result: null };

      const tok = state.nextToken;
      const leased = issueLease(state.jobs[idx], worker, tok, now, this.config.leaseTtl);
      const jobs = state.jobs.map((j, i) => (i === idx ? leased : j));
      const handle: LeaseHandle = { worker, jobId: leased.id, token: tok };
      return {
        next: { nextJobId: state.nextJobId, nextToken: tok + 1, jobs },
        result: handle,
      };
    });
  }

  /** Attempt to renew an active lease; rejects stale or expired handles cleanly. */
  async heartbeat(handle: LeaseHandle): Promise<boolean> {
    return this.store.transaction(async (state) => {
      const idx = state.jobs.findIndex(j => j.id === handle.jobId);
      if (idx === -1) return { next: state, result: false };
      const now = this.clock.now();
      if (!canAcceptToken(state.jobs[idx], handle.worker, handle.token, now)) {
        return { next: state, result: false };
      }
      const renewed = renewLease(state.jobs[idx], handle.worker, handle.token, now, this.config.leaseTtl);
      const jobs = state.jobs.map((j, i) => (i === idx ? renewed : j));
      return { next: { ...state, jobs }, result: true };
    });
  }

  /** Fenced completion: commits side effect and marks job done iff `canAcceptToken` holds. */
  async complete(handle: LeaseHandle): Promise<boolean> {
    return this.store.transaction(async (state) => {
      const idx = state.jobs.findIndex(j => j.id === handle.jobId);
      if (idx === -1) return { next: state, result: false };
      const now = this.clock.now();
      const job = state.jobs[idx];
      if (!canAcceptToken(job, handle.worker, handle.token, now)) {
        return { next: state, result: false };
      }
      const effect: CommittedEffect = {
        jobId: job.id,
        worker: handle.worker,
        token: handle.token,
        committedAt: now,
        leaseUntil: job.leaseUntil,
      };
      await this.sink.commit(effect);
      const done = completeJob(job, handle.worker, handle.token, now);
      const jobs = state.jobs.map((j, i) => (i === idx ? done : j));
      return { next: { ...state, jobs }, result: true };
    });
  }

  /** Explicit worker failure/nack: routes to retry backoff or dead-letter queue. */
  async failWork(handle: LeaseHandle): Promise<boolean> {
    return this.store.transaction(async (state) => {
      const idx = state.jobs.findIndex(j => j.id === handle.jobId);
      if (idx === -1) return { next: state, result: false };
      const now = this.clock.now();
      const job = state.jobs[idx];
      if (!canAcceptToken(job, handle.worker, handle.token, now)) {
        return { next: state, result: false };
      }
      const failed = expireOrFailJob(job, now, this.config.retryBackoff);
      const jobs = state.jobs.map((j, i) => (i === idx ? failed : j));
      return { next: { ...state, jobs }, result: true };
    });
  }

  /** Cancel a ready or leased job (leaving any in-flight worker fenced out). */
  async cancel(jobId: number): Promise<boolean> {
    return this.store.transaction(async (state) => {
      const idx = state.jobs.findIndex(j => j.id === jobId);
      if (idx === -1) return { next: state, result: false };
      const job = state.jobs[idx];
      if (job.status !== "ready" && job.status !== "leased") {
        return { next: state, result: false };
      }
      const cancelled = cancelJob(job);
      const jobs = state.jobs.map((j, i) => (i === idx ? cancelled : j));
      return { next: { ...state, jobs }, result: true };
    });
  }

  /** Background sweeper: reclaims all expired leases into retry backoff or dead-letter. */
  async reclaim(): Promise<void> {
    await this.store.transaction(async (state) => {
      const jobs = reclaimExpired(state.jobs, this.clock.now(), this.config.retryBackoff);
      return { next: { ...state, jobs }, result: undefined };
    });
  }

  async getSnapshot(): Promise<{ now: number; nextJobId: number; nextToken: number; jobs: Job[]; committed: CommittedEffect[] }> {
    const [state, committed] = await Promise.all([this.store.read(), this.sink.list()]);
    jobConservation(state.jobs);
    return {
      now: this.clock.now(),
      nextJobId: state.nextJobId,
      nextToken: state.nextToken,
      jobs: state.jobs,
      committed,
    };
  }
}
