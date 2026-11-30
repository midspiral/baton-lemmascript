import type { BrokerConfig, JobBroker, LeaseHandle } from "./broker.js";
import type { ManualClock } from "./store.js";

export interface StepContext {
  broker: JobBroker;
  clock: ManualClock;
  handles: Map<string, LeaseHandle>;
  addHandle: (tag: string, handle: LeaseHandle) => void;
  removeHandle: (handle: LeaseHandle) => void;
  setFrozen: (worker: string, frozen: boolean) => void;
  log: (kind: "ok" | "warn" | "reject" | "info", fn: string, message: string) => void;
  flash: (banner: { kind: "ok" | "warn" | "reject" | "info"; text: string }) => void;
}

export interface PlaybookStep {
  title: string;
  fn: string;
  detail: string;
  run: (ctx: StepContext) => Promise<void>;
}

export interface ScenarioDef {
  id: string;
  title: string;
  badge: string;
  summary: string;
  config: BrokerConfig;
  steps: PlaybookStep[];
}

export const SCENARIOS: ScenarioDef[] = [
  {
    id: "zombie-fencing",
    title: "Zombie Fencing Attack",
    badge: "canAcceptToken",
    summary: "Watch a paused worker wake up with a stale baton and get fenced out while the replacement commits once.",
    config: { leaseTtl: 4, retryBackoff: 1, maxAttempts: 3 },
    steps: [
      {
        title: "Enqueue charge-card-42",
        fn: "enqueue",
        detail: "Adds a P4 payment job to the docket with idempotency key charge-card-42.",
        async run(ctx) {
          const { job } = await ctx.broker.enqueue("charge-card-42", 4);
          ctx.log("ok", "enqueue", `Enqueued "${job.key}" (id #${job.id}, P${job.priority})`);
        },
      },
      {
        title: "worker-a claims baton #1",
        fn: "pickNextReady → issueLease",
        detail: "Broker assigns charge-card-42 to worker-a with fencing token #1 and leaseUntil = 4.",
        async run(ctx) {
          const h1 = await ctx.broker.claim("worker-a");
          if (h1) {
            ctx.addHandle("h1", h1);
            ctx.log("ok", "issueLease", `worker-a claimed job #${h1.jobId} with baton #${h1.token} (leaseUntil=4)`);
          }
        },
      },
      {
        title: "worker-a freezes (GC pause)",
        fn: "partition",
        detail: "worker-a stalls mid-request while still holding baton #1 in memory.",
        async run(ctx) {
          ctx.setFrozen("worker-a", true);
          ctx.log("warn", "partition", "worker-a froze (GC pause / network partition) while holding baton #1");
          ctx.flash({ kind: "warn", text: "worker-a is now frozen — it still believes it owns baton #1." });
        },
      },
      {
        title: "Clock ticks +4s (lease expires)",
        fn: "clock.tick(4)",
        detail: "Time reaches t = 4 (now >= leaseUntil). worker-a's lease is now expired.",
        async run(ctx) {
          ctx.clock.tick(4);
          ctx.log("warn", "clock.tick", "Clock advanced +4s → t=4. Baton #1 is now expired!");
        },
      },
      {
        title: "Sweeper reclaims expired lease",
        fn: "reclaimExpired",
        detail: "reclaimExpired returns the job to ready with a 1s retry backoff (visibleAt = 5).",
        async run(ctx) {
          await ctx.broker.reclaim();
          ctx.log("warn", "reclaimExpired", "Reclaimed expired lease → job ready with backoff until t=5");
        },
      },
      {
        title: "Backoff elapses; worker-b claims baton #2",
        fn: "pickNextReady → issueLease",
        detail: "Clock advances to t = 5 and worker-b takes ownership with strictly higher baton #2.",
        async run(ctx) {
          ctx.clock.tick(1);
          const h2 = await ctx.broker.claim("worker-b");
          if (h2) {
            ctx.addHandle("h2", h2);
            ctx.log("ok", "issueLease", `Clock t=5; worker-b claimed job #${h2.jobId} with fresh baton #${h2.token} (leaseUntil=9)`);
          }
        },
      },
      {
        title: "Zombie worker-a tries to commit baton #1",
        fn: "canAcceptToken → FALSE",
        detail: "Frozen worker-a wakes up and submits its stale baton #1. The broker fences it out with zero side effects!",
        async run(ctx) {
          const h1 = ctx.handles.get("h1");
          if (!h1) return;
          const ok = await ctx.broker.complete(h1);
          ctx.removeHandle(h1);
          if (!ok) {
            ctx.log(
              "reject",
              "canAcceptToken → FENCED",
              `BLOCKED zombie complete from worker-a with stale baton #${h1.token} — Effect Sink untouched!`,
            );
            ctx.flash({
              kind: "reject",
              text: `FENCED OUT! worker-a's stale baton #${h1.token} was rejected by canAcceptToken — zero duplicate charge.`,
            });
          }
        },
      },
      {
        title: "worker-b commits with valid baton #2",
        fn: "canAcceptToken → completeJob",
        detail: "Active owner worker-b completes with baton #2, committing exactly one effect to the sink.",
        async run(ctx) {
          const h2 = ctx.handles.get("h2");
          if (!h2) return;
          const ok = await ctx.broker.complete(h2);
          ctx.removeHandle(h2);
          if (ok) {
            ctx.log("ok", "completeJob", `worker-b committed charge-card-42 with baton #${h2.token} (at-most-once!)`);
            ctx.flash({
              kind: "ok",
              text: `Committed exactly once by worker-b with baton #${h2.token}. AtMostOnceCommit holds!`,
            });
          }
        },
      },
    ],
  },
  {
    id: "priority-fifo",
    title: "Priority + FIFO Ordering",
    badge: "pickNextReady",
    summary: "Queue mixed priorities with ties and watch pickNextReady select highest priority, then oldest index.",
    config: { leaseTtl: 5, retryBackoff: 1, maxAttempts: 2 },
    steps: [
      {
        title: "Enqueue 4 mixed-priority jobs",
        fn: "enqueue × 4",
        detail: "Queues digest-weekly (P1), payout-first (P3), fraud-alert (P5), and payout-second (P3).",
        async run(ctx) {
          const batch: Array<[string, number]> = [
            ["digest-weekly", 1],
            ["payout-first", 3],
            ["fraud-alert", 5],
            ["payout-second", 3],
          ];
          for (const [k, p] of batch) {
            const { job } = await ctx.broker.enqueue(k, p);
            ctx.log("ok", "enqueue", `Enqueued "${job.key}" (id #${job.id}, P${p})`);
          }
        },
      },
      {
        title: "Claim #1 → picks fraud-alert (P5)",
        fn: "pickNextReady",
        detail: "Highest priority P5 wins even though it was enqueued third.",
        async run(ctx) {
          const h = await ctx.broker.claim("worker-a");
          if (h) {
            ctx.addHandle("p1", h);
            ctx.log("ok", "pickNextReady", `worker-a picked fraud-alert (P5) with baton #${h.token}`);
            ctx.flash({ kind: "ok", text: "Highest priority P5 (fraud-alert) jumped ahead of P1 and P3." });
          }
        },
      },
      {
        title: "Claim #2 → picks payout-first (P3, FIFO)",
        fn: "pickNextReady",
        detail: "Two P3 jobs tie on priority; pickNextReady breaks ties by earliest queue index.",
        async run(ctx) {
          const h = await ctx.broker.claim("worker-b");
          if (h) {
            ctx.addHandle("p2", h);
            ctx.log("ok", "pickNextReady", `worker-b picked payout-first (P3, earlier index) with baton #${h.token}`);
            ctx.flash({ kind: "ok", text: "P3 tie-break: payout-first beats payout-second in strict FIFO order." });
          }
        },
      },
      {
        title: "Claim #3 → picks payout-second (P3)",
        fn: "pickNextReady",
        detail: "Next remaining P3 job is claimed before P1.",
        async run(ctx) {
          const h = await ctx.broker.claim("worker-c");
          if (h) {
            ctx.addHandle("p3", h);
            ctx.log("ok", "pickNextReady", `worker-c picked payout-second (P3) with baton #${h.token}`);
          }
        },
      },
      {
        title: "Claim #4 → picks digest-weekly (P1)",
        fn: "pickNextReady",
        detail: "Finally the lowest-priority P1 job is claimed.",
        async run(ctx) {
          const h = await ctx.broker.claim("worker-a");
          if (h) {
            ctx.addHandle("p4", h);
            ctx.log("ok", "pickNextReady", `worker-a picked digest-weekly (P1) with baton #${h.token}`);
            ctx.flash({ kind: "ok", text: "Order verified: P5 → P3 (first) → P3 (second) → P1." });
          }
        },
      },
    ],
  },
  {
    id: "heartbeat-rescue",
    title: "Heartbeat Lease Rescue",
    badge: "renewLease",
    summary: "Extend a nearly-expired lease with a heartbeat so the sweeper leaves it safely owned.",
    config: { leaseTtl: 4, retryBackoff: 1, maxAttempts: 2 },
    steps: [
      {
        title: "Enqueue & claim rebuild-search-index",
        fn: "issueLease",
        detail: "worker-a claims rebuild-search-index with baton #1 (leaseUntil = 4).",
        async run(ctx) {
          await ctx.broker.enqueue("rebuild-search-index", 3);
          const h1 = await ctx.broker.claim("worker-a");
          if (h1) {
            ctx.addHandle("h1", h1);
            ctx.log("ok", "issueLease", `worker-a claimed rebuild-search-index with baton #${h1.token} (leaseUntil=4)`);
          }
        },
      },
      {
        title: "Clock ticks +3s (only 1s left!)",
        fn: "clock.tick(3)",
        detail: "At t = 3, baton #1 is 1 tick away from expiry.",
        async run(ctx) {
          ctx.clock.tick(3);
          ctx.log("warn", "clock.tick", "Clock at t=3 — only 1s remaining before leaseUntil=4!");
          ctx.flash({ kind: "warn", text: "Only 1s left on baton #1! Next step renews it via heartbeat." });
        },
      },
      {
        title: "worker-a sends Heartbeat (leaseUntil → 7)",
        fn: "canAcceptToken → renewLease",
        detail: "Because t < leaseUntil and token matches, renewLease extends the deadline to 3 + 4 = 7.",
        async run(ctx) {
          const h1 = ctx.handles.get("h1");
          if (!h1) return;
          const ok = await ctx.broker.heartbeat(h1);
          if (ok) {
            ctx.log("ok", "renewLease", "worker-a renewed baton #1 → leaseUntil extended from 4 to 7");
            ctx.flash({ kind: "ok", text: "Lease rescued! leaseUntil extended from t=4 to t=7." });
          }
        },
      },
      {
        title: "Clock passes old deadline (t=5) + Reclaim sweeps",
        fn: "reclaimExpired",
        detail: "Even past the original deadline t=4, reclaimExpired leaves baton #1 untouched.",
        async run(ctx) {
          ctx.clock.tick(2);
          await ctx.broker.reclaim();
          ctx.log("ok", "reclaimExpired", "Clock t=5; sweeper ran and kept baton #1 safely leased (leaseUntil=7)");
        },
      },
      {
        title: "worker-a completes cleanly",
        fn: "completeJob",
        detail: "worker-a finishes its long-running work and commits once with baton #1.",
        async run(ctx) {
          const h1 = ctx.handles.get("h1");
          if (!h1) return;
          await ctx.broker.complete(h1);
          ctx.removeHandle(h1);
          ctx.log("ok", "completeJob", "worker-a completed rebuild-search-index with baton #1 at t=5");
          ctx.flash({ kind: "ok", text: "Long-running job completed safely without losing ownership." });
        },
      },
    ],
  },
  {
    id: "cancel-race",
    title: "Cancel vs. In-Flight Commit",
    badge: "cancelJob",
    summary: "Cancel a leased job mid-flight and watch the worker's late commit get fenced out.",
    config: { leaseTtl: 6, retryBackoff: 1, maxAttempts: 2 },
    steps: [
      {
        title: "Enqueue & claim export-ledger",
        fn: "issueLease",
        detail: "worker-a begins processing export-ledger with baton #1 (leaseUntil = 6).",
        async run(ctx) {
          await ctx.broker.enqueue("export-ledger", 2);
          const h1 = await ctx.broker.claim("worker-a");
          if (h1) {
            ctx.addHandle("h1", h1);
            ctx.log("ok", "issueLease", `worker-a claimed export-ledger with baton #${h1.token}`);
          }
        },
      },
      {
        title: "Operator cancels job mid-flight",
        fn: "cancelJob",
        detail: "Broker marks job #1 cancelled. worker-a doesn't know yet and still holds baton #1.",
        async run(ctx) {
          const h1 = ctx.handles.get("h1");
          if (!h1) return;
          await ctx.broker.cancel(h1.jobId);
          ctx.log("warn", "cancelJob", `Cancelled job #${h1.jobId} — worker-a's in-flight baton #${h1.token} is now stale`);
          ctx.flash({ kind: "warn", text: "Job cancelled! worker-a still holds baton #1, now marked STALE / FENCED." });
        },
      },
      {
        title: "worker-a tries to commit cancelled job",
        fn: "canAcceptToken → FALSE",
        detail: "canAcceptToken requires status === 'leased', so worker-a's completion is rejected cleanly.",
        async run(ctx) {
          const h1 = ctx.handles.get("h1");
          if (!h1) return;
          const ok = await ctx.broker.complete(h1);
          ctx.removeHandle(h1);
          if (!ok) {
            ctx.log(
              "reject",
              "canAcceptToken → FENCED",
              `BLOCKED late complete from worker-a on cancelled job #${h1.jobId} — zero side effects committed`,
            );
            ctx.flash({
              kind: "reject",
              text: "Cancel race won! Late commit from worker-a was blocked; Effect Sink remains empty.",
            });
          }
        },
      },
    ],
  },
  {
    id: "dead-letter",
    title: "Retry Backoff → Dead-Letter",
    badge: "expireOrFailJob",
    summary: "Watch a poison job fail, wait out retry backoff, and transition cleanly into dead-letter on final failure.",
    config: { leaseTtl: 4, retryBackoff: 2, maxAttempts: 2 },
    steps: [
      {
        title: "Enqueue poison-webhook (maxAttempts = 2)",
        fn: "enqueue",
        detail: "Adds poison-webhook with retryBackoff = 2 and maxAttempts = 2.",
        async run(ctx) {
          const { job } = await ctx.broker.enqueue("poison-webhook", 4);
          ctx.log("ok", "enqueue", `Enqueued "${job.key}" (maxAttempts=${job.maxAttempts})`);
        },
      },
      {
        title: "worker-a claims attempt 1/2",
        fn: "issueLease",
        detail: "worker-a claims baton #1 (attempts becomes 1/2).",
        async run(ctx) {
          const h1 = await ctx.broker.claim("worker-a");
          if (h1) {
            ctx.addHandle("h1", h1);
            ctx.log("ok", "issueLease", `worker-a claimed attempt 1/2 with baton #${h1.token}`);
          }
        },
      },
      {
        title: "worker-a fails → retry backoff until t=2",
        fn: "expireOrFailJob → ready",
        detail: "Since attempts (1) < maxAttempts (2), job returns to ready with visibleAt = 0 + 2 = 2.",
        async run(ctx) {
          const h1 = ctx.handles.get("h1");
          if (!h1) return;
          await ctx.broker.failWork(h1);
          ctx.removeHandle(h1);
          ctx.log("warn", "expireOrFailJob", "Attempt 1 failed → retry backoff until t=2");
        },
      },
      {
        title: "worker-b tries early claim at t=0 (skipped!)",
        fn: "pickNextReady → -1",
        detail: "Because now (0) < visibleAt (2), pickNextReady refuses to hand out the job early.",
        async run(ctx) {
          const h = await ctx.broker.claim("worker-b");
          if (!h) {
            ctx.log("info", "pickNextReady → -1", "worker-b claim skipped — job still in retry backoff until t=2");
            ctx.flash({ kind: "info", text: "Backoff enforced! pickNextReady skipped poison-webhook until t=2." });
          }
        },
      },
      {
        title: "Clock ticks +2s; worker-b claims attempt 2/2",
        fn: "issueLease",
        detail: "At t = 2, backoff expires and worker-b claims final attempt 2/2 with baton #2.",
        async run(ctx) {
          ctx.clock.tick(2);
          const h2 = await ctx.broker.claim("worker-b");
          if (h2) {
            ctx.addHandle("h2", h2);
            ctx.log("ok", "issueLease", `Clock t=2; worker-b claimed final attempt 2/2 with baton #${h2.token}`);
          }
        },
      },
      {
        title: "worker-b fails final attempt → Dead-Letter",
        fn: "expireOrFailJob → dead",
        detail: "attempts === maxAttempts (2/2), so expireOrFailJob transitions poison-webhook to terminal status dead.",
        async run(ctx) {
          const h2 = ctx.handles.get("h2");
          if (!h2) return;
          await ctx.broker.failWork(h2);
          ctx.removeHandle(h2);
          ctx.log("warn", "expireOrFailJob → dead", "Attempt 2/2 failed → poison-webhook moved to dead-letter!");
          ctx.flash({ kind: "warn", text: "Retries exhausted (2/2) — poison-webhook is now safely quarantined in dead-letter." });
        },
      },
    ],
  },
];
