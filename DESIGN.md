# Baton — Design & Verification Methodology

Baton is a lease-based distributed job queue with monotonic fencing tokens, built from day 1 on **LemmaScript**, **`lemmascript-quint`**, and **Quint**.

The core distributed problem is classic and unforgiving: a worker claims a job under a time-bounded lease, stalls in a GC pause or network partition, and wakes up *after* the broker has already reclaimed the lease and handed the job to a second worker. Without monotonic fencing tokens checked at the commit boundary, both workers execute the job's side effect (e.g., double-charging a card).

---

## Four-Layer Verification Architecture

Baton separates single-call algorithmic correctness (unbounded) from multi-actor temporal interleavings (bounded) and async runtime conformance:

### 1. Unbounded Pure Core ([`src/queue.ts`](src/queue.ts) → LemmaScript / Dafny)
All queue-length-dependent logic is written in production TypeScript with `//@` contracts and proved in Dafny for **all queue lengths $N \ge 0$**:

- **5-State Conservation (`jobConservation`):** `countReady + countLeased + countDone + countDead + countCancelled === jobs.length`.
- **Priority + FIFO Scheduling (`pickNextReady`):** sound (returned index is ready and `visibleAt <= now`), optimal (no other eligible job has higher priority, or equal priority with an earlier index), and complete (`-1` implies no eligible job exists).
- **Idempotent Deduplication (`findByKey`):** sound, leftmost, and complete across all existing jobs.
- **Fencing-Token Admission (`canAcceptToken`) & Per-Job Transitions:** `issueLease`, `renewLease`, `completeJob`, `expireOrFailJob` (retry backoff vs. dead-letter at `attempts >= maxAttempts`), and `cancelJob`.
- **Bulk Lease Reclamation (`reclaimExpired`):** frame-preserving sweep converting every expired lease (`status === "leased" && leaseUntil <= now`) into retry backoff or dead-letter without touching active leases or terminal jobs.

**Result:** **40 verified, 0 errors**, zero axioms, with ~25 lines of textbook induction in [`src/queue.dfy`](src/queue.dfy).

### 2. Generated Quint Contract Seam ([`src/queue.contracts.qnt`](src/queue.contracts.qnt) via `lemmascript-quint`)
`lemmascript-quint` consumes `lsc info --typed --bodies src/queue.ts` and strictly emits Quint types, structural `foldl` helpers (`count*`, `reclaimExpired`), `*_requires` / `*_ensures`, and bounded nondeterministic oracles (`pickNextReady_valid`, `findByKey_valid`, `canAcceptToken_valid`). Zero queue logic is duplicated by hand in Quint.

### 3. Multi-Actor Temporal Protocol ([`specs/baton.qnt`](specs/baton.qnt) → Quint)
Models the distributed hazards that single-call Hoare logic cannot express:

- Independent wall-clock `tick` vs. background `reclaim` sweeper (allowing leases to expire *before* reclamation runs).
- Concurrent workers claiming, heartbeating, completing, failing, or crashing silently (`workerCrash`).
- Zombie workers holding stale `(worker, jobId, token)` handles in `inFlight` after lease expiry, reclamation, reassignment, or mid-flight `cancel`.
- **Invariants (`SafetyInv`):** `AtMostOnceCommitInv`, `FencingMonotonicInv`, `CommittedBeforeExpiryInv`, `UniqueKeyInv`, `ContractsAndConservationInv`, and `AttemptsAndLifecycleInv`.
- **Non-vacuity witnesses** (1,000 traces × 30 steps, seed `0x42`):
  - `zombieCompleteRejectedWitness` (5/1000)
  - `deadLetterWitness` (26/1000)
  - `cancelRaceWitness` (97/1000)
  - `heartbeatExtensionWitness` (34/1000)
- **Executable protocol scenarios:** 3/3 `quint test` runs (`zombieFencingRejectedTest`, `deadLetterAfterRetriesTest`, `heartbeatAndCancelRaceTest`).

### 4. Async Production Runtime & Model-Based Testing ([`src/broker.ts`](src/broker.ts), [`src/store.ts`](src/store.ts), [`test/mbt.ts`](test/mbt.ts))
`JobBroker` wraps the verified pure core behind injectable async boundaries (`Clock`, `AsyncJobStore`, `AsyncEffectSink`). Using `lemmascript-quint/connect`, `test/mbt.ts` replays **60 Quint `--mbt` ITF traces (1,860 verified async steps)** step-by-step against the real async `JobBroker`, asserting exact canonical equality of `(now, nextJobId, nextToken, jobs, inFlight, committed)` after every transition with **100% action coverage across all 9 actions**.

The Vite web showcase ([`src/App.tsx`](src/App.tsx), [`src/scenarios.ts`](src/scenarios.ts)) drives this exact same `JobBroker` and `src/queue.ts` core with step-by-step interactive playbooks and a live invariants ribbon.

---

## Symmetric Bug Matrix

| Bug class | Concrete example in Baton | LemmaScript (`queue.ts`) | Quint (`baton.qnt`) | Async MBT (`test/mbt.ts`) |
|---|---|---|---|---|
| **Temporal / concurrency race** | Broker forgets to check `now < leaseUntil` on completion, letting an expired lease commit before `reclaim` sweeps it. | Passes if contract omits the check. | **Catches immediately** (`CommittedBeforeExpiryInv`, 17-state counterexample). | Catches if code omits a spec guard. |
| **Unbounded algorithmic bug** | Off-by-one in `pickNextReady` or `findByKey` that only triggers past Quint's 3-job finite domain (e.g., 200 jobs). | **Catches statically for all $N \ge 0$** (Dafny VC fails). | Passes on 3-job model. | Passes on 3-job traces. |
| **Async shell / model drift** | `JobBroker.claim` forgets to increment `nextToken` or commits the effect before checking `canAcceptToken`. | Passes — `queue.ts` is untouched. | Passes — `baton.qnt` still increments `nextToken`. | **Catches immediately** on the exact diverging async step. |

---

## What Contract Mutation Testing Revealed (`npm run test:mutate`)

Dogfooding `lemmascript-quint mutate` on Baton directly shaped `lemmascript-quint`'s **sub-conjunct mutation** feature:

1. **`pickNextReady` (3/3 relational clauses killed):**
   - Dropping soundness (`isEligible`), priority/FIFO optimality (`outranksAt`), or completeness (`-1` iff no eligible job) each produces a counterexample in 7–20 states.
2. **`findByKey` (completeness killed; soundness & leftmost survived):**
   - Dropping completeness (`findByKey[3]`) breaks `UniqueKeyInv` in 20 states by allowing duplicate keys to be enqueued.
   - Dropping soundness (`findByKey[1]`) *survived* because falsely returning an existing index for an absent key silently drops an enqueue rather than violating `UniqueKeyInv` — an authentic signal that catching dropped enqueues requires a non-dropping liveness/postcondition property.
3. **`canAcceptToken` (sub-conjunct mutation on `\result === (A && B && C && D)`):**
   - Before sub-conjunct mutation, deleting the lone definitional `ensures` clause caused an `emit-error` because downstream functions call `canAcceptToken` as a pure helper.
   - With sub-conjunct mutation, `lemmascript-quint` mutates each of the 4 conjuncts independently with **0 `emit-error`s**:
     - `canAcceptToken[0.3]` (`now < j.leaseUntil`) → **killed** (17-state counterexample violating `CommittedBeforeExpiryInv`).
     - `canAcceptToken[0.0]` (`j.status === "leased"`) → **survived** because every non-leased state resets `leaseUntil = 0`, making `now < 0` already false (structural masking).
     - `canAcceptToken[0.1]` (`j.worker === worker`) → **survived** because strictly monotonic global `nextToken` makes every lease token globally unique across workers.
     - `canAcceptToken[0.2]` (`j.token === token`) → **survived** at 150 samples because `j.worker === worker` already blocks cross-worker zombies; killing `[0.2]` requires the *same* worker to reclaim the *same* job while holding its own stale handle.

---

## Explicit Trust Boundary

What remains outside the formal proof:
- Real durable storage backends (e.g., PostgreSQL / Redis transactions implementing `AsyncJobStore`) and crash-recovery durability of those engines.
- Physical clock skew across distributed nodes (Baton assumes a single authoritative broker clock, as in a single-leader DB or Durable Object).
- External downstream systems honoring the fencing token if called outside `JobBroker.complete` / `AsyncEffectSink`.
- React DOM rendering (`src/App.tsx`, `src/styles.css`).
