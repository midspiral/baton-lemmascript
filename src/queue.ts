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
  //@ contract Returns a number between 0 and jobs.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).
  //@ decreases jobs.length
  //@ ensures 0 <= \result && \result <= jobs.length
  if (jobs.length === 0) return 0;
  return (jobs[0].status === "ready" ? 1 : 0) + countReady(jobs.slice(1));
}

export function countLeased(jobs: Job[]): number {
  //@ verify
  //@ contract Returns a number between 0 and jobs.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).
  //@ decreases jobs.length
  //@ ensures 0 <= \result && \result <= jobs.length
  if (jobs.length === 0) return 0;
  return (jobs[0].status === "leased" ? 1 : 0) + countLeased(jobs.slice(1));
}

export function countDone(jobs: Job[]): number {
  //@ verify
  //@ contract Returns a number between 0 and jobs.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).
  //@ decreases jobs.length
  //@ ensures 0 <= \result && \result <= jobs.length
  if (jobs.length === 0) return 0;
  return (jobs[0].status === "done" ? 1 : 0) + countDone(jobs.slice(1));
}

export function countDead(jobs: Job[]): number {
  //@ verify
  //@ contract Returns a number between 0 and jobs.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).
  //@ decreases jobs.length
  //@ ensures 0 <= \result && \result <= jobs.length
  if (jobs.length === 0) return 0;
  return (jobs[0].status === "dead" ? 1 : 0) + countDead(jobs.slice(1));
}

export function countCancelled(jobs: Job[]): number {
  //@ verify
  //@ contract Returns a number between 0 and jobs.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).
  //@ decreases jobs.length
  //@ ensures 0 <= \result && \result <= jobs.length
  if (jobs.length === 0) return 0;
  return (jobs[0].status === "cancelled" ? 1 : 0) + countCancelled(jobs.slice(1));
}

export function jobConservation(jobs: Job[]): boolean {
  //@ verify
  //@ contract Establishes that countReady, countLeased, countDone, countDead, and countCancelled sum to jobs.length (the boolean return value itself is not constrained).
  //@ decreases jobs.length
  //@ ensures countReady(jobs) + countLeased(jobs) + countDone(jobs) + countDead(jobs) + countCancelled(jobs) === jobs.length
  if (jobs.length === 0) return true;
  return jobConservation(jobs.slice(1));
}

// ── Eligibility & strict priority/FIFO ordering ───────────────

export function isEligible(j: Job, now: number): boolean {
  //@ verify
  //@ contract Returns true if and only if job j has status "ready" and visibleAt <= now.
  //@ ensures \result === (j.status === "ready" && j.visibleAt <= now)
  return j.status === "ready" && j.visibleAt <= now;
}

// True iff job `a` at index `ai` strictly outranks job `b` at index `bi`
// (higher priority wins; ties break by earlier queue index).
export function outranksAt(a: Job, ai: number, b: Job, bi: number): boolean {
  //@ verify
  //@ contract Returns true if and only if job a has higher priority than job b, or equal priority with a smaller index (ai < bi).
  //@ ensures \result === (a.priority > b.priority || (a.priority === b.priority && ai < bi))
  return a.priority > b.priority || (a.priority === b.priority && ai < bi);
}

// ── Unbounded priority-queue selector (sound + optimal + complete) ──

export function pickBestFrom(jobs: Job[], now: number, idx: number, best: number): number {
  //@ verify
  //@ contract Given idx in [0, jobs.length] and best holding either -1 (if no job before idx is eligible) or the highest-ranked eligible index before idx, returns an eligible index in jobs that outranks all other eligible jobs, or -1 if no job in jobs is eligible.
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
  //@ contract Returns the index of an eligible job in jobs that outranks every other eligible job at time now, or -1 if no job is eligible.
  //@ ensures \result === -1 || (0 <= \result && \result < jobs.length)
  //@ ensures \result >= 0 ==> isEligible(jobs[\result], now)
  //@ ensures \result >= 0 ==> forall(i, 0 <= i && i < jobs.length && isEligible(jobs[i], now) ==> i === \result || outranksAt(jobs[\result], \result, jobs[i], i))
  //@ ensures \result === -1 ==> forall(i, 0 <= i && i < jobs.length ==> !isEligible(jobs[i], now))
  return pickBestFrom(jobs, now, 0, -1);
}

// ── Idempotency-key dedup lookup (sound + leftmost + complete) ──

export function findByKeyFrom(jobs: Job[], key: string, idx: number): number {
  //@ verify
  //@ contract Starting at index idx (0 <= idx <= jobs.length), returns the smallest index at or after idx whose job has the given key, or -1 if no job from idx onward matches.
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
  //@ contract Returns the smallest index in jobs whose job has the given key, or -1 if no job has that key.
  //@ ensures \result === -1 || (0 <= \result && \result < jobs.length)
  //@ ensures \result >= 0 ==> jobs[\result].key === key
  //@ ensures \result >= 0 ==> forall(i, 0 <= i && i < \result ==> jobs[i].key !== key)
  //@ ensures \result === -1 ==> forall(i, 0 <= i && i < jobs.length ==> jobs[i].key !== key)
  return findByKeyFrom(jobs, key, 0);
}

// ── Fencing-token admission & per-job transitions ─────────────

export function canAcceptToken(j: Job, worker: string, token: number, now: number): boolean {
  //@ verify
  //@ contract Returns true if and only if job j is "leased", owned by worker, matches token, and has now < j.leaseUntil.
  //@ ensures \result === (j.status === "leased" && j.worker === worker && j.token === token && now < j.leaseUntil)
  return j.status === "leased" && j.worker === worker && j.token === token && now < j.leaseUntil;
}

export function issueLease(j: Job, worker: string, nextToken: number, now: number, leaseTtl: number): Job {
  //@ verify
  //@ contract Given an eligible job with attempts < maxAttempts, nextToken > j.token, and leaseTtl > 0, returns a copy of j with status "leased", worker set, leaseUntil = now + leaseTtl, token = nextToken, and attempts incremented by 1.
  //@ requires isEligible(j, now) && j.attempts < j.maxAttempts && nextToken > j.token && leaseTtl > 0
  //@ ensures \result === { ...j, status: "leased", worker, leaseUntil: now + leaseTtl, token: nextToken, attempts: j.attempts + 1 }
  return { ...j, status: "leased", worker, leaseUntil: now + leaseTtl, token: nextToken, attempts: j.attempts + 1 };
}

export function renewLease(j: Job, worker: string, token: number, now: number, leaseTtl: number): Job {
  //@ verify
  //@ contract Given a job accepting (worker, token) at time now and leaseTtl > 0, returns a copy of j with leaseUntil updated to now + leaseTtl and all other fields unchanged.
  //@ requires canAcceptToken(j, worker, token, now) && leaseTtl > 0
  //@ ensures \result === { ...j, leaseUntil: now + leaseTtl }
  return { ...j, leaseUntil: now + leaseTtl };
}

export function completeJob(j: Job, worker: string, token: number, now: number): Job {
  //@ verify
  //@ contract Given a job accepting (worker, token) at time now, returns a copy of j with status "done", worker cleared to "", leaseUntil set to 0, and all other fields unchanged.
  //@ requires canAcceptToken(j, worker, token, now)
  //@ ensures \result === { ...j, status: "done", worker: "", leaseUntil: 0 }
  return { ...j, status: "done", worker: "", leaseUntil: 0 };
}

export function expireOrFailJob(j: Job, now: number, backoff: number): Job {
  //@ verify
  //@ contract Given a "leased" job and backoff >= 0, clears worker to "" and leaseUntil to 0, setting status to "dead" if attempts >= maxAttempts or to "ready" with visibleAt = now + backoff otherwise, leaving all other fields unchanged.
  //@ requires j.status === "leased" && backoff >= 0
  //@ ensures \result === (j.attempts >= j.maxAttempts ? { ...j, status: "dead", worker: "", leaseUntil: 0 } : { ...j, status: "ready", worker: "", leaseUntil: 0, visibleAt: now + backoff })
  if (j.attempts >= j.maxAttempts) {
    return { ...j, status: "dead", worker: "", leaseUntil: 0 };
  }
  return { ...j, status: "ready", worker: "", leaseUntil: 0, visibleAt: now + backoff };
}

export function cancelJob(j: Job): Job {
  //@ verify
  //@ contract Given a job with status "ready" or "leased", returns a copy of j with status "cancelled", worker cleared to "", leaseUntil set to 0, and all other fields unchanged.
  //@ requires j.status === "ready" || j.status === "leased"
  //@ ensures \result === { ...j, status: "cancelled", worker: "", leaseUntil: 0 }
  return { ...j, status: "cancelled", worker: "", leaseUntil: 0 };
}

// ── Expired-lease reclamation sweep (lowers to Quint foldl) ───

export function reclaimExpired(jobs: Job[], now: number, backoff: number): Job[] {
  //@ verify
  //@ contract Given backoff >= 0, returns a same-length job list replacing every "leased" job with now >= leaseUntil by expireOrFailJob(job, now, backoff) while leaving all other jobs unchanged, ensuring no remaining job in the result is "leased" with now >= leaseUntil.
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
