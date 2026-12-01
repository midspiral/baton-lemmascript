/**
 * Async Model-Based Testing (`lemmascript-quint/connect`) for Baton.
 *
 * Replays Quint `--mbt` ITF traces from `specs/baton.qnt` step-by-step against
 * the REAL async `JobBroker` + `InMemoryAsyncJobStore` + `InMemoryAsyncEffectSink`
 * + LemmaScript-verified `src/queue.ts`, asserting exact canonical state equality
 * after every async transition.
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { JobBroker, type LeaseHandle } from "../src/broker.js";
import { InMemoryAsyncEffectSink, InMemoryAsyncJobStore, ManualClock } from "../src/store.js";

async function loadConnect() {
  for (const dir of [process.env.LEMMASCRIPT_QUINT_ROOT, ".tooling/lemmascript-quint", "../lemmascript-quint"].filter(Boolean) as string[]) {
    const local = resolve(dir, "dist/connect.js");
    if (existsSync(local)) return await import(pathToFileURL(local).href);
  }
  const pkg = "lemmascript-quint/connect";
  return await import(pkg);
}

const { runQuintMBT } = await loadConnect();

function getVar(s: Record<string, unknown>, name: string): unknown {
  return s[name] ?? s[`baton::${name}`];
}

function handleKey(h: LeaseHandle): string {
  return `${h.worker}:${h.jobId}:${h.token}`;
}

function createAsyncBrokerDriver() {
  let clock: ManualClock;
  let broker: JobBroker;
  let inFlight: Map<string, LeaseHandle>;

  return {
    async step(action: string, picks: Record<string, unknown>) {
      if (action === "init") {
        clock = new ManualClock();
        broker = new JobBroker(
          new InMemoryAsyncJobStore(),
          new InMemoryAsyncEffectSink(),
          clock,
          { leaseTtl: 2, retryBackoff: 1, maxAttempts: 2 },
        );
        inFlight = new Map();
        return;
      }
      if (action === "enqueue") {
        await broker.enqueue(String(picks.k), Number(picks.prio));
        return;
      }
      if (action === "claim") {
        const handle = await broker.claim(String(picks.w));
        if (handle) inFlight.set(handleKey(handle), handle);
        return;
      }
      if (action === "heartbeat") {
        const h = picks.h as LeaseHandle;
        const ok = await broker.heartbeat(h);
        if (!ok) inFlight.delete(handleKey(h));
        return;
      }
      if (action === "complete") {
        const h = picks.h as LeaseHandle;
        await broker.complete(h);
        inFlight.delete(handleKey(h));
        return;
      }
      if (action === "failWork") {
        const h = picks.h as LeaseHandle;
        await broker.failWork(h);
        inFlight.delete(handleKey(h));
        return;
      }
      if (action === "cancel") {
        const snap = await broker.getSnapshot();
        const job = snap.jobs[Number(picks.i)];
        await broker.cancel(job.id);
        return;
      }
      if (action === "workerCrash") {
        const h = picks.h as LeaseHandle;
        inFlight.delete(handleKey(h));
        return;
      }
      if (action === "tick") {
        clock.tick(1);
        return;
      }
      if (action === "reclaim") {
        await broker.reclaim();
        return;
      }
      throw new Error(`Unknown Quint action: ${action}`);
    },

    async getState() {
      const snap = await broker.getSnapshot();
      return {
        now: snap.now,
        nextJobId: snap.nextJobId,
        nextToken: snap.nextToken,
        jobs: snap.jobs,
        inFlight: new Set(inFlight.values()),
        committed: snap.committed,
      };
    },
  };
}

const report = await runQuintMBT({
  spec: "specs/baton.qnt",
  main: "baton",
  nTraces: 60,
  maxSteps: 30,
  seed: "0x42",
  invariant: "SafetyInv",
  decode: { bigint: "number", sets: "set", maps: "map" },
  requiredActions: [
    "enqueue",
    "claim",
    "heartbeat",
    "complete",
    "failWork",
    "cancel",
    "workerCrash",
    "tick",
    "reclaim",
  ],
  createDriver: createAsyncBrokerDriver,
  extractSpecState(decoded: Record<string, unknown>) {
    return {
      now: getVar(decoded, "now"),
      nextJobId: getVar(decoded, "nextJobId"),
      nextToken: getVar(decoded, "nextToken"),
      jobs: getVar(decoded, "jobs"),
      inFlight: getVar(decoded, "inFlight"),
      committed: getVar(decoded, "committed"),
    };
  },
});

console.log(
  `ok   async quint-connect MBT: replayed ${report.tracesReplayed} traces (${report.totalSteps} verified async steps) against real JobBroker + verified queue.ts`,
);
console.log("     action coverage:", report.actionCounts);
