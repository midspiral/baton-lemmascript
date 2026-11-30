import type { BrokerConfig, JobBroker, LeaseHandle } from "./broker.js";
import type { ManualClock } from "./store.js";

export interface ScenarioContext {
  broker: JobBroker;
  clock: ManualClock;
  addHandle: (handle: LeaseHandle) => void;
  setFrozen: (worker: string, frozen: boolean) => void;
  log: (kind: "ok" | "warn" | "reject" | "info", fn: string, message: string) => void;
}

export interface ScenarioDef {
  id: string;
  title: string;
  badge: string;
  summary: string;
  callout: string;
  config: BrokerConfig;
  setup: (ctx: ScenarioContext) => Promise<void>;
}

export const SCENARIOS: ScenarioDef[] = [
  {
    id: "zombie-fencing",
    title: "Zombie Fencing Attack",
    badge: "Fencing Tokens",
    summary: "worker-a pauses past its lease; worker-b takes over with baton #2 while zombie worker-a still holds stale baton #1.",
    callout:
      "Click Complete on frozen worker-a (baton #1) to watch canAcceptToken fence out the zombie — then Complete on worker-b (baton #2) to commit once.",
    config: { leaseTtl: 4, retryBackoff: 1, maxAttempts: 3 },
    async setup(ctx) {
      const { job } = await ctx.broker.enqueue("charge-card-42", 4);
      ctx.log("ok", "enqueue", `Enqueued ${job.key} (id #${job.id}, P${job.priority})`);

      const h1 = await ctx.broker.claim("worker-a");
      if (h1) {
        ctx.addHandle(h1);
        ctx.log("ok", "pickNextReady → issueLease", `worker-a claimed ${job.key} with baton #${h1.token} (leaseUntil=4)`);
      }

      ctx.setFrozen("worker-a", true);
      ctx.log("warn", "partition", "worker-a froze (GC pause / network split) while still holding baton #1");

      ctx.clock.tick(4);
      ctx.log("info", "clock", "Clock advanced to t=4 — baton #1 is now expired (now >= leaseUntil)");

      await ctx.broker.reclaim();
      ctx.log("warn", "reclaimExpired", "Sweeper reclaimed expired lease → job ready after 1s retry backoff (visibleAt=5)");

      ctx.clock.tick(1);
      ctx.log("info", "clock", "Clock advanced to t=5 — retry backoff elapsed");

      const h2 = await ctx.broker.claim("worker-b");
      if (h2) {
        ctx.addHandle(h2);
        ctx.log("ok", "pickNextReady → issueLease", `worker-b claimed ${job.key} with fresh baton #${h2.token} (leaseUntil=9)`);
      }
    },
  },
  {
    id: "priority-fifo",
    title: "Priority + FIFO Ordering",
    badge: "pickNextReady",
    summary: "Four jobs with mixed priorities and tie-breakers queued together.",
    callout:
      "Click Claim Next on workers to watch pickNextReady strictly serve P5 first, then both P3 jobs in FIFO enqueue order, then P1.",
    config: { leaseTtl: 5, retryBackoff: 1, maxAttempts: 2 },
    async setup(ctx) {
      const batch: Array<[string, number]> = [
        ["digest-weekly", 1],
        ["payout-first", 3],
        ["fraud-alert", 5],
        ["payout-second", 3],
      ];
      for (const [k, p] of batch) {
        const { job } = await ctx.broker.enqueue(k, p);
        ctx.log("ok", "enqueue", `Enqueued ${job.key} (id #${job.id}, P${p})`);
      }
    },
  },
  {
    id: "heartbeat-rescue",
    title: "Heartbeat Lease Rescue",
    badge: "renewLease",
    summary: "worker-a is 1 tick away from losing its lease on a long-running job.",
    callout:
      "Click Heartbeat on worker-a to extend leaseUntil from t=4 to t=7 before ticking the clock — or tick +1s without heartbeating to see it expire.",
    config: { leaseTtl: 4, retryBackoff: 1, maxAttempts: 2 },
    async setup(ctx) {
      const { job } = await ctx.broker.enqueue("rebuild-search-index", 3);
      ctx.log("ok", "enqueue", `Enqueued ${job.key} (P3)`);
      const h1 = await ctx.broker.claim("worker-a");
      if (h1) {
        ctx.addHandle(h1);
        ctx.log("ok", "issueLease", `worker-a claimed ${job.key} with baton #${h1.token} (leaseUntil=4)`);
      }
      ctx.clock.tick(3);
      ctx.log("warn", "clock", "Clock advanced to t=3 — only 1s remaining on baton #1!");
    },
  },
  {
    id: "cancel-race",
    title: "Cancel vs. In-Flight Commit",
    badge: "cancelJob",
    summary: "worker-a is processing a job that gets cancelled mid-flight.",
    callout:
      "Click Cancel on export-ledger in the Docket, then click Complete on worker-a — the cancelled job fences out baton #1 so zero side effects commit.",
    config: { leaseTtl: 6, retryBackoff: 1, maxAttempts: 2 },
    async setup(ctx) {
      const { job } = await ctx.broker.enqueue("export-ledger", 2);
      ctx.log("ok", "enqueue", `Enqueued ${job.key} (P2)`);
      const h1 = await ctx.broker.claim("worker-a");
      if (h1) {
        ctx.addHandle(h1);
        ctx.log("ok", "issueLease", `worker-a claimed ${job.key} with baton #${h1.token} (leaseUntil=6)`);
      }
    },
  },
  {
    id: "dead-letter",
    title: "Retry Backoff → Dead-Letter",
    badge: "expireOrFailJob",
    summary: "A poison job with maxAttempts = 2 fails once, waits out retry backoff, and dead-letters on its final failure.",
    callout:
      "Click Fail on worker-b (attempt 2/2) to watch expireOrFailJob move poison-webhook directly into the dead-letter state.",
    config: { leaseTtl: 4, retryBackoff: 2, maxAttempts: 2 },
    async setup(ctx) {
      const { job } = await ctx.broker.enqueue("poison-webhook", 4);
      ctx.log("ok", "enqueue", `Enqueued ${job.key} (maxAttempts=2)`);
      const h1 = await ctx.broker.claim("worker-a");
      if (h1) {
        ctx.log("ok", "issueLease", `worker-a claimed attempt 1/2 (baton #${h1.token})`);
        await ctx.broker.failWork(h1);
        ctx.log("warn", "expireOrFailJob", "Attempt 1 failed → retry backoff until t=2");
      }
      ctx.clock.tick(2);
      ctx.log("info", "clock", "Clock advanced to t=2 — retry backoff elapsed");
      const h2 = await ctx.broker.claim("worker-b");
      if (h2) {
        ctx.addHandle(h2);
        ctx.log("ok", "issueLease", `worker-b claimed final attempt 2/2 (baton #${h2.token})`);
      }
    },
  },
];
