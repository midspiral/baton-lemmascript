import { test } from "node:test";
import assert from "node:assert/strict";
import { JobBroker } from "../src/broker.js";
import { InMemoryAsyncEffectSink, InMemoryAsyncJobStore, ManualClock } from "../src/store.js";
import { countDead, countDone, countReady } from "../src/queue.js";

test("zombie worker waking up after lease expiry is fenced out; replacement commits once", async () => {
  const clock = new ManualClock();
  const broker = new JobBroker(new InMemoryAsyncJobStore(), new InMemoryAsyncEffectSink(), clock, {
    leaseTtl: 2,
    retryBackoff: 1,
    maxAttempts: 2,
  });

  await broker.enqueue("order-1", 5);
  const h1 = await broker.claim("w1");
  assert.ok(h1 && h1.token === 1);

  // w1 stalls past leaseUntil = 2; sweeper reclaims -> visibleAt = 3
  clock.tick(2);
  await broker.reclaim();
  assert.equal(await broker.claim("w2"), null, "respects retry backoff before visibleAt");

  clock.tick(1);
  const h2 = await broker.claim("w2");
  assert.ok(h2 && h2.token === 2);

  // Zombie w1 wakes up with stale token 1 -> rejected!
  assert.equal(await broker.complete(h1), false);
  // Active w2 commits once with token 2
  assert.equal(await broker.complete(h2), true);

  const snap = await broker.getSnapshot();
  assert.equal(snap.committed.length, 1);
  assert.equal(snap.committed[0].worker, "w2");
  assert.equal(snap.committed[0].token, 2);
  assert.equal(countDone(snap.jobs), 1);
});

test("scales cleanly past finite Quint bounds (200-job priority + dedup + dead-letter)", async () => {
  const clock = new ManualClock();
  const broker = new JobBroker(new InMemoryAsyncJobStore(), new InMemoryAsyncEffectSink(), clock, {
    leaseTtl: 2,
    retryBackoff: 1,
    maxAttempts: 2,
  });

  for (let i = 0; i < 200; i++) {
    const res = await broker.enqueue(`job-${i}`, i % 10);
    assert.equal(res.deduplicated, false);
  }
  // Duplicate key is idempotently deduplicated
  const dup = await broker.enqueue("job-42", 99);
  assert.equal(dup.deduplicated, true);

  // Highest priority (9), earliest index (job-9) is claimed first
  const first = await broker.claim("w1");
  assert.ok(first);
  const snap1 = await broker.getSnapshot();
  const claimedJob = snap1.jobs.find(j => j.id === first.jobId)!;
  assert.equal(claimedJob.key, "job-9");
  assert.equal(claimedJob.priority, 9);

  // Exhaust retries -> dead-letter
  assert.equal(await broker.failWork(first), true);
  clock.tick(1);
  const second = await broker.claim("w2");
  assert.ok(second && second.jobId === first.jobId && second.token === 2);
  assert.equal(await broker.failWork(second), true);

  const snap2 = await broker.getSnapshot();
  assert.equal(countDead(snap2.jobs), 1);
  assert.equal(countReady(snap2.jobs), 199);
});
