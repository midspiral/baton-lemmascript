/**
 * Injectable async storage, clock, and fenced effect-sink interfaces for LeaseQ.
 *
 * Separating effects behind these async boundaries lets the exact same
 * `JobBroker` production code run over real databases/clocks AND be driven
 * deterministically step-by-step by `lemmascript-quint/connect` MBT traces.
 */

import type { Job } from "./queue.js";

export interface BrokerSnapshot {
  nextJobId: number;
  nextToken: number;
  jobs: Job[];
}

export interface CommittedEffect {
  jobId: number;
  worker: string;
  token: number;
  committedAt: number;
  leaseUntil: number;
}

export interface Clock {
  now(): number;
}

export interface AsyncJobStore {
  /** Execute an atomic read-modify-write transaction over the queue state. */
  transaction<T>(fn: (state: BrokerSnapshot) => Promise<{ next: BrokerSnapshot; result: T }>): Promise<T>;
  read(): Promise<BrokerSnapshot>;
}

export interface AsyncEffectSink {
  /** Commit a fenced side effect. Must reject stale/duplicate commits if called unsafely. */
  commit(effect: CommittedEffect): Promise<void>;
  list(): Promise<CommittedEffect[]>;
}

export class ManualClock implements Clock {
  private t = 0;
  now(): number {
    return this.t;
  }
  tick(delta = 1): number {
    this.t += delta;
    return this.t;
  }
}

export class InMemoryAsyncJobStore implements AsyncJobStore {
  private state: BrokerSnapshot = { nextJobId: 1, nextToken: 1, jobs: [] };
  private queue: Promise<unknown> = Promise.resolve();

  async transaction<T>(
    fn: (state: BrokerSnapshot) => Promise<{ next: BrokerSnapshot; result: T }>,
  ): Promise<T> {
    const run = this.queue.then(async () => {
      // Simulate real async I/O turn boundary and snapshot isolation.
      await Promise.resolve();
      const snapshot = structuredClone(this.state);
      const { next, result } = await fn(snapshot);
      await Promise.resolve();
      this.state = structuredClone(next);
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  async read(): Promise<BrokerSnapshot> {
    await this.queue;
    return structuredClone(this.state);
  }
}

export class InMemoryAsyncEffectSink implements AsyncEffectSink {
  private effects: CommittedEffect[] = [];

  async commit(effect: CommittedEffect): Promise<void> {
    await Promise.resolve();
    this.effects.push(structuredClone(effect));
  }

  async list(): Promise<CommittedEffect[]> {
    await Promise.resolve();
    return structuredClone(this.effects);
  }
}
