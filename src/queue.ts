//@ backend dafny

// ═══════════════════════════════════════════════════════════════
// Baton — Verified Unbounded Lease-Based Job Queue Core
//
// Proved in LemmaScript (Dafny) for ALL queue lengths N >= 0,
// exported to Quint via `lemmascript-quint`:
//   1. Exact job-state conservation across all 5 lifecycle states.
//   2. Priority + FIFO-index job selection (`pickNextReady`):
//      sound, priority/FIFO-optimal, and complete.
//   3. Idempotency-key deduplication (`findByKey`):
//      sound, leftmost, and complete.
//   4. Fencing-token & lease-deadline admission (`canAcceptToken`)
//      and per-job transitions (`issueLease`, `renewLease`,
//      `completeJob`, `expireOrFailJob`, `cancelJob`).
//   5. Expired-lease reclamation sweep (`reclaimExpired`):
//      frame-preserving, deadline-complete, and attempts-safe.
// ═══════════════════════════════════════════════════════════════

export type JobStatus = "ready" | "leased" | "done" | "dead" | "cancelled";

export interface Job {
  id: number;
  key: string;
  priority: number;
  visibleAt: number;
  attempts: number;
  maxAttempts: number;
  status: JobStatus;
  worker: string;
  leaseUntil: number;
  token: number;
}

// ── Counting & conservation helpers (lower to Quint foldl) ────

export function countReady(jobs: Job[]): number {
  //@ verify
  //@ contract Bounded between 0 and the queue size; that it counts ready jobs comes from the function body, not the proven contract.
  //@ decreases jobs.length
  //@ ensures 0 <= \result && \result <= jobs.length
  if (jobs.length === 0) return 0;
  return (jobs[0].status === "ready" ? 1 : 0) + countReady(jobs.slice(1));
}

export function countLeased(jobs: Job[]): number {
  //@ verify
  //@ contract Bounded between 0 and the queue size; that it counts leased jobs comes from the function body, not the proven contract.
  //@ decreases jobs.length
  //@ ensures 0 <= \result && \result <= jobs.length
  if (jobs.length === 0) return 0;
  return (jobs[0].status === "leased" ? 1 : 0) + countLeased(jobs.slice(1));
}

export function countDone(jobs: Job[]): number {
  //@ verify
  //@ contract Bounded between 0 and the queue size; that it counts done jobs comes from the function body, not the proven contract.
  //@ decreases jobs.length
  //@ ensures 0 <= \result && \result <= jobs.length
  if (jobs.length === 0) return 0;
  return (jobs[0].status === "done" ? 1 : 0) + countDone(jobs.slice(1));
}

export function countDead(jobs: Job[]): number {
  //@ verify
  //@ contract Bounded between 0 and the queue size; that it counts dead jobs comes from the function body, not the proven contract.
  //@ decreases jobs.length
  //@ ensures 0 <= \result && \result <= jobs.length
  if (jobs.length === 0) return 0;
  return (jobs[0].status === "dead" ? 1 : 0) + countDead(jobs.slice(1));
}

export function countCancelled(jobs: Job[]): number {
  //@ verify
  //@ contract Bounded between 0 and the queue size; that it counts cancelled jobs comes from the function body, not the proven contract.
  //@ decreases jobs.length
  //@ ensures 0 <= \result && \result <= jobs.length
  if (jobs.length === 0) return 0;
  return (jobs[0].status === "cancelled" ? 1 : 0) + countCancelled(jobs.slice(1));
}

export function jobConservation(jobs: Job[]): boolean {
  //@ verify
  //@ contract Lifecycle conservation: ready, leased, done, dead, and cancelled counts always sum to the total queue size (the boolean return value itself is unconstrained).
  //@ decreases jobs.length
  //@ ensures countReady(jobs) + countLeased(jobs) + countDone(jobs) + countDead(jobs) + countCancelled(jobs) === jobs.length
  if (jobs.length === 0) return true;
  return jobConservation(jobs.slice(1));
}

// ── Eligibility & strict priority/FIFO ordering ───────────────

export function isEligible(j: Job, now: number): boolean {
  //@ verify
  //@ contract Job readiness: true exactly when the job is ready and its visibility time has arrived.
  //@ ensures \result === (j.status === "ready" && j.visibleAt <= now)
  return j.status === "ready" && j.visibleAt <= now;
}

// True iff job `a` at index `ai` strictly outranks job `b` at index `bi`
// (higher priority wins; ties break by earlier queue index).
export function outranksAt(a: Job, ai: number, b: Job, bi: number): boolean {
  //@ verify
  //@ contract Priority-FIFO ordering: one job outranks another when it has higher priority, or equal priority at an earlier queue position.
  //@ ensures \result === (a.priority > b.priority || (a.priority === b.priority && ai < bi))
  return a.priority > b.priority || (a.priority === b.priority && ai < bi);
}

// ── Unbounded priority-queue selector (sound + optimal + complete) ──

export function pickBestFrom(jobs: Job[], now: number, idx: number, best: number): number {
  //@ verify
  //@ contract Incremental queue scan: given the best eligible job seen before idx, returns the highest-ranked eligible job across the whole queue, or -1 if none is eligible.
  //@ requires 0 <= idx && idx <= jobs.length
  //@ requires best === -1 || (0 <= best && best < idx && isEligible(jobs[best], now))
  //@ requires best === -1 ==> forall(i, 0 <= i && i < idx ==> !isEligible(jobs[i], now))
  //@ requires best >= 0 ==> forall(i, 0 <= i && i < idx && isEligible(jobs[i], now) ==> i === best || outranksAt(jobs[best], best, jobs[i], i))
  //@ decreases jobs.length - idx
  //@ ensures \result === -1 || (0 <= \result && \result < jobs.length)
  //@ ensures \result >= 0 ==> isEligible(jobs[\result], now)
  //@ ensures \result >= 0 ==> forall(i, 0 <= i && i < jobs.length && isEligible(jobs[i], now) ==> i === \result || outranksAt(jobs[\result], \result, jobs[i], i))
  //@ ensures \result === -1 ==> forall(i, 0 <= i && i < jobs.length ==> !isEligible(jobs[i], now))
  if (idx === jobs.length) return best;
  if (isEligible(jobs[idx], now)) {
    if (best === -1 || outranksAt(jobs[idx], idx, jobs[best], best)) {
      return pickBestFrom(jobs, now, idx + 1, idx);
    }
  }
  return pickBestFrom(jobs, now, idx + 1, best);
}

export function pickNextReady(jobs: Job[], now: number): number {
  //@ verify
  //@ contract Priority-FIFO dispatch: selects the eligible job that outranks every other eligible job at time now, or -1 if no job is ready and visible.
  //@ ensures \result === -1 || (0 <= \result && \result < jobs.length)
  //@ ensures \result >= 0 ==> isEligible(jobs[\result], now)
  //@ ensures \result >= 0 ==> forall(i, 0 <= i && i < jobs.length && isEligible(jobs[i], now) ==> i === \result || outranksAt(jobs[\result], \result, jobs[i], i))
  //@ ensures \result === -1 ==> forall(i, 0 <= i && i < jobs.length ==> !isEligible(jobs[i], now))
  return pickBestFrom(jobs, now, 0, -1);
}

// ── Idempotency-key dedup lookup (sound + leftmost + complete) ──

export function findByKeyFrom(jobs: Job[], key: string, idx: number): number {
  //@ verify
  //@ contract Leftmost idempotency-key search from a starting offset: returns the earliest job at or after idx with the given key, or -1 if none remains.
  //@ requires 0 <= idx && idx <= jobs.length
  //@ decreases jobs.length - idx
  //@ ensures \result === -1 || (idx <= \result && \result < jobs.length)
  //@ ensures \result >= 0 ==> jobs[\result].key === key
  //@ ensures \result >= 0 ==> forall(i, idx <= i && i < \result ==> jobs[i].key !== key)
  //@ ensures \result === -1 ==> forall(i, idx <= i && i < jobs.length ==> jobs[i].key !== key)
  if (idx === jobs.length) return -1;
  if (jobs[idx].key === key) return idx;
  return findByKeyFrom(jobs, key, idx + 1);
}

export function findByKey(jobs: Job[], key: string): number {
  //@ verify
  //@ contract Idempotency-key lookup: returns the earliest job matching the given key, or -1 if no job has that key.
  //@ ensures \result === -1 || (0 <= \result && \result < jobs.length)
  //@ ensures \result >= 0 ==> jobs[\result].key === key
  //@ ensures \result >= 0 ==> forall(i, 0 <= i && i < \result ==> jobs[i].key !== key)
  //@ ensures \result === -1 ==> forall(i, 0 <= i && i < jobs.length ==> jobs[i].key !== key)
  return findByKeyFrom(jobs, key, 0);
}

// ── Fencing-token admission & per-job transitions ─────────────

export function canAcceptToken(j: Job, worker: string, token: number, now: number): boolean {
  //@ verify
  //@ contract Fencing-token admission: accepts a worker action only while the job is leased to that worker with the matching token and before its lease expires.
  //@ ensures \result === (j.status === "leased" && j.worker === worker && j.token === token && now < j.leaseUntil)
  return j.status === "leased" && j.worker === worker && j.token === token && now < j.leaseUntil;
}

export function issueLease(j: Job, worker: string, nextToken: number, now: number, leaseTtl: number): Job {
  //@ verify
  //@ contract Lease grant: transitions an eligible job (with attempts remaining, a strictly higher fencing token, and a positive TTL) to leased, assigns the worker and deadline, records the new token, and increments attempts.
  //@ requires isEligible(j, now) && j.attempts < j.maxAttempts && nextToken > j.token && leaseTtl > 0
  //@ ensures \result === { ...j, status: "leased", worker, leaseUntil: now + leaseTtl, token: nextToken, attempts: j.attempts + 1 }
  return { ...j, status: "leased", worker, leaseUntil: now + leaseTtl, token: nextToken, attempts: j.attempts + 1 };
}

export function renewLease(j: Job, worker: string, token: number, now: number, leaseTtl: number): Job {
  //@ verify
  //@ contract Lease heartbeat: extends a valid lease's deadline by a positive TTL without altering any other job field.
  //@ requires canAcceptToken(j, worker, token, now) && leaseTtl > 0
  //@ ensures \result === { ...j, leaseUntil: now + leaseTtl }
  return { ...j, leaseUntil: now + leaseTtl };
}

export function completeJob(j: Job, worker: string, token: number, now: number): Job {
  //@ verify
  //@ contract Job completion: for a valid active lease, marks the job done and clears its worker and lease deadline while leaving other fields unchanged.
  //@ requires canAcceptToken(j, worker, token, now)
  //@ ensures \result === { ...j, status: "done", worker: "", leaseUntil: 0 }
  return { ...j, status: "done", worker: "", leaseUntil: 0 };
}

export function expireOrFailJob(j: Job, now: number, backoff: number): Job {
  //@ verify
  //@ contract Failure and retry policy: ends a leased job's lease (clearing worker and deadline), dead-lettering it once max attempts are reached or returning it to ready after the backoff delay.
  //@ requires j.status === "leased" && backoff >= 0
  //@ ensures \result === (j.attempts >= j.maxAttempts ? { ...j, status: "dead", worker: "", leaseUntil: 0 } : { ...j, status: "ready", worker: "", leaseUntil: 0, visibleAt: now + backoff })
  if (j.attempts >= j.maxAttempts) {
    return { ...j, status: "dead", worker: "", leaseUntil: 0 };
  }
  return { ...j, status: "ready", worker: "", leaseUntil: 0, visibleAt: now + backoff };
}

export function cancelJob(j: Job): Job {
  //@ verify
  //@ contract Job cancellation: transitions a ready or leased job to cancelled and clears its worker and lease deadline while leaving other fields unchanged.
  //@ requires j.status === "ready" || j.status === "leased"
  //@ ensures \result === { ...j, status: "cancelled", worker: "", leaseUntil: 0 }
  return { ...j, status: "cancelled", worker: "", leaseUntil: 0 };
}

// ── Expired-lease reclamation sweep (lowers to Quint foldl) ───

export function reclaimExpired(jobs: Job[], now: number, backoff: number): Job[] {
  //@ verify
  //@ contract Expired-lease sweep: applies failure/retry to every leased job whose deadline has passed while leaving all other jobs untouched, leaving no expired leases behind.
  //@ requires backoff >= 0
  //@ decreases jobs.length
  //@ ensures \result.length === jobs.length
  //@ ensures forall(i, 0 <= i && i < jobs.length ==> (jobs[i].status === "leased" && now >= jobs[i].leaseUntil ? \result[i] === expireOrFailJob(jobs[i], now, backoff) : \result[i] === jobs[i]))
  //@ ensures forall(i, 0 <= i && i < \result.length ==> !(\result[i].status === "leased" && now >= \result[i].leaseUntil))
  if (jobs.length === 0) return [];
  const j = jobs[0];
  const rest = reclaimExpired(jobs.slice(1), now, backoff);
  if (j.status === "leased" && now >= j.leaseUntil) {
    return [expireOrFailJob(j, now, backoff), ...rest];
  }
  return [j, ...rest];
}
