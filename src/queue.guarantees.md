# Guarantees: src/queue.ts

Generated: 2026-12-18

> Verification is **assumed** (run `lsc check` to discharge the proofs). This report vets only that each `//@ contract` faithfully describes its formal `requires`/`ensures`, via claimcheck's blind round-trip.

## Coverage

- **19** backed contracts: 19 confirmed, 0 disputed
- **0** gaps (contract with no formal spec behind it)

## Claimcheck Results

| Function | Contract | Status |
|----------|----------|--------|
| `countReady` | Bounded between 0 and the queue size; that it counts ready jobs comes from the function body, not the proven contract. | ✅ confirmed |
| `countLeased` | Bounded between 0 and the queue size; that it counts leased jobs comes from the function body, not the proven contract. | ✅ confirmed |
| `countDone` | Bounded between 0 and the queue size; that it counts done jobs comes from the function body, not the proven contract. | ✅ confirmed |
| `countDead` | Bounded between 0 and the queue size; that it counts dead jobs comes from the function body, not the proven contract. | ✅ confirmed |
| `countCancelled` | Bounded between 0 and the queue size; that it counts cancelled jobs comes from the function body, not the proven contract. | ✅ confirmed |
| `jobConservation` | Lifecycle conservation: ready, leased, done, dead, and cancelled counts always sum to the total queue size (the boolean return value itself is unconstrained). | ✅ confirmed |
| `isEligible` | Job readiness: true exactly when the job is ready and its visibility time has arrived. | ✅ confirmed |
| `outranksAt` | Priority-FIFO ordering: one job outranks another when it has higher priority, or equal priority at an earlier queue position. | ✅ confirmed |
| `pickBestFrom` | Incremental queue scan: given the best eligible job seen before idx, returns the highest-ranked eligible job across the whole queue, or -1 if none is eligible. | ✅ confirmed |
| `pickNextReady` | Priority-FIFO dispatch: selects the eligible job that outranks every other eligible job at time now, or -1 if no job is ready and visible. | ✅ confirmed |
| `findByKeyFrom` | Leftmost idempotency-key search from a starting offset: returns the earliest job at or after idx with the given key, or -1 if none remains. | ✅ confirmed |
| `findByKey` | Idempotency-key lookup: returns the earliest job matching the given key, or -1 if no job has that key. | ✅ confirmed |
| `canAcceptToken` | Fencing-token admission: accepts a worker action only while the job is leased to that worker with the matching token and before its lease expires. | ✅ confirmed |
| `issueLease` | Lease grant: transitions an eligible job (with attempts remaining, a strictly higher fencing token, and a positive TTL) to leased, assigns the worker and deadline, records the new token, and increments attempts. | ✅ confirmed |
| `renewLease` | Lease heartbeat: extends a valid lease's deadline by a positive TTL without altering any other job field. | ✅ confirmed |
| `completeJob` | Job completion: for a valid active lease, marks the job done and clears its worker and lease deadline while leaving other fields unchanged. | ✅ confirmed |
| `expireOrFailJob` | Failure and retry policy: ends a leased job's lease (clearing worker and deadline), dead-lettering it once max attempts are reached or returning it to ready after the backoff delay. | ✅ confirmed |
| `cancelJob` | Job cancellation: transitions a ready or leased job to cancelled and clears its worker and lease deadline while leaving other fields unchanged. | ✅ confirmed |
| `reclaimExpired` | Expired-lease sweep: applies failure/retry to every leased job whose deadline has passed while leaving all other jobs untouched, leaving no expired leases behind. | ✅ confirmed |

## Confirmed Guarantees

**Bounded between 0 and the queue size; that it counts ready jobs comes from the function body, not the proven contract.** — `countReady`
```
countReady(jobs: Job[]): number
  ensures 0 <= \result && \result <= jobs.length
```
- Back-translation: This function returns a number for the given jobs array. The contract only guarantees that the returned number is between 0 and the length of the array, inclusive.

**Bounded between 0 and the queue size; that it counts leased jobs comes from the function body, not the proven contract.** — `countLeased`
```
countLeased(jobs: Job[]): number
  ensures 0 <= \result && \result <= jobs.length
```
- Back-translation: This function returns a number for the given jobs array. The contract only guarantees that the returned number is between 0 and the length of the array, inclusive.

**Bounded between 0 and the queue size; that it counts done jobs comes from the function body, not the proven contract.** — `countDone`
```
countDone(jobs: Job[]): number
  ensures 0 <= \result && \result <= jobs.length
```
- Back-translation: This function returns a number for the given jobs array. The contract only guarantees that the returned number is between 0 and the length of the array, inclusive.

**Bounded between 0 and the queue size; that it counts dead jobs comes from the function body, not the proven contract.** — `countDead`
```
countDead(jobs: Job[]): number
  ensures 0 <= \result && \result <= jobs.length
```
- Back-translation: This function returns a number for the given jobs array. The contract only guarantees that the returned number is between 0 and the length of the array, inclusive.

**Bounded between 0 and the queue size; that it counts cancelled jobs comes from the function body, not the proven contract.** — `countCancelled`
```
countCancelled(jobs: Job[]): number
  ensures 0 <= \result && \result <= jobs.length
```
- Back-translation: This function returns a number for the given jobs array. The contract only guarantees that the returned number is between 0 and the length of the array, inclusive.

**Lifecycle conservation: ready, leased, done, dead, and cancelled counts always sum to the total queue size (the boolean return value itself is unconstrained).** — `jobConservation`
```
jobConservation(jobs: Job[]): boolean
  ensures countReady(jobs) + countLeased(jobs) + countDone(jobs) + countDead(jobs) + countCancelled(jobs) === jobs.length
```
- Back-translation: This function returns a boolean, and the contract guarantees that the total of countReady, countLeased, countDone, countDead, and countCancelled on the same jobs array equals jobs.length.

**Job readiness: true exactly when the job is ready and its visibility time has arrived.** — `isEligible`
```
isEligible(j: Job, now: number): boolean
  ensures \result === (j.status === "ready" && j.visibleAt <= now)
```
- Back-translation: This function returns a boolean that is exactly true when the job's status is "ready" and its visibleAt field is less than or equal to now, and exactly false otherwise.

**Priority-FIFO ordering: one job outranks another when it has higher priority, or equal priority at an earlier queue position.** — `outranksAt`
```
outranksAt(a: Job, ai: number, b: Job, bi: number): boolean
  ensures \result === (a.priority > b.priority || (a.priority === b.priority && ai < bi))
```
- Back-translation: This function returns a boolean that is exactly true when either a.priority is greater than b.priority, or the priorities are equal and ai is less than bi; otherwise it is false.

**Incremental queue scan: given the best eligible job seen before idx, returns the highest-ranked eligible job across the whole queue, or -1 if none is eligible.** — `pickBestFrom`
```
pickBestFrom(jobs: Job[], now: number, idx: number, best: number): number
  requires 0 <= idx && idx <= jobs.length
  requires best === -1 || (0 <= best && best < idx && isEligible(jobs[best], now))
  requires best === -1 ==> forall(i, 0 <= i && i < idx ==> !isEligible(jobs[i], now))
  requires best >= 0 ==> forall(i, 0 <= i && i < idx && isEligible(jobs[i], now) ==> i === best || outranksAt(jobs[best], best, jobs[i], i))
  ensures \result === -1 || (0 <= \result && \result < jobs.length)
  ensures \result >= 0 ==> isEligible(jobs[\result], now)
  ensures \result >= 0 ==> forall(i, 0 <= i && i < jobs.length && isEligible(jobs[i], now) ==> i === \result || outranksAt(jobs[\result], \result, jobs[i], i))
  ensures \result === -1 ==> forall(i, 0 <= i && i < jobs.length ==> !isEligible(jobs[i], now))
```
- Back-translation: This function returns an index into jobs, or -1. The preconditions say idx is between 0 and jobs.length inclusive. They also say that best is either -1, or else it is an index before idx whose job is eligible at time now. If best is -1, then no eligible job exists among indices before idx. If best is nonnegative, then among all eligible jobs before idx, best is the unique chosen one in the sense that every other eligible earlier index is either equal to best or is outranked by jobs[best] at index best. The postconditions say the result is either -1 or a valid index into the whole jobs array. If the result is nonnegative, then jobs[result] is eligible at now. If the result is nonnegative, then every eligible job anywhere in the array is either exactly at result or is outranked by jobs[result] at result. If the result is -1, then there are no eligible jobs anywhere in the array.

**Priority-FIFO dispatch: selects the eligible job that outranks every other eligible job at time now, or -1 if no job is ready and visible.** — `pickNextReady`
```
pickNextReady(jobs: Job[], now: number): number
  ensures \result === -1 || (0 <= \result && \result < jobs.length)
  ensures \result >= 0 ==> isEligible(jobs[\result], now)
  ensures \result >= 0 ==> forall(i, 0 <= i && i < jobs.length && isEligible(jobs[i], now) ==> i === \result || outranksAt(jobs[\result], \result, jobs[i], i))
  ensures \result === -1 ==> forall(i, 0 <= i && i < jobs.length ==> !isEligible(jobs[i], now))
```
- Back-translation: This function returns an index into jobs, or -1. The contract says the result is either -1 or a valid index. If it is a valid index, that job is eligible at time now. Also, if it is a valid index, then every eligible job in the array is either at that same index or is outranked by the chosen job at that index. If the result is -1, then there are no eligible jobs in the array.

**Leftmost idempotency-key search from a starting offset: returns the earliest job at or after idx with the given key, or -1 if none remains.** — `findByKeyFrom`
```
findByKeyFrom(jobs: Job[], key: string, idx: number): number
  requires 0 <= idx && idx <= jobs.length
  ensures \result === -1 || (idx <= \result && \result < jobs.length)
  ensures \result >= 0 ==> jobs[\result].key === key
  ensures \result >= 0 ==> forall(i, idx <= i && i < \result ==> jobs[i].key !== key)
  ensures \result === -1 ==> forall(i, idx <= i && i < jobs.length ==> jobs[i].key !== key)
```
- Back-translation: This function searches from index idx onward and returns either -1 or an index. The contract says idx must be between 0 and jobs.length inclusive. If the result is nonnegative, it lies between idx and jobs.length - 1, jobs[result].key equals the requested key, and no earlier position from idx up to result - 1 has that key. If the result is -1, then no position from idx to the end has that key.

**Idempotency-key lookup: returns the earliest job matching the given key, or -1 if no job has that key.** — `findByKey`
```
findByKey(jobs: Job[], key: string): number
  ensures \result === -1 || (0 <= \result && \result < jobs.length)
  ensures \result >= 0 ==> jobs[\result].key === key
  ensures \result >= 0 ==> forall(i, 0 <= i && i < \result ==> jobs[i].key !== key)
  ensures \result === -1 ==> forall(i, 0 <= i && i < jobs.length ==> jobs[i].key !== key)
```
- Back-translation: This function returns either -1 or an index. If the result is nonnegative, it is a valid index, jobs[result].key equals the requested key, and no earlier index has that key. If the result is -1, then no index in the array has that key.

**Fencing-token admission: accepts a worker action only while the job is leased to that worker with the matching token and before its lease expires.** — `canAcceptToken`
```
canAcceptToken(j: Job, worker: string, token: number, now: number): boolean
  ensures \result === (j.status === "leased" && j.worker === worker && j.token === token && now < j.leaseUntil)
```
- Back-translation: This function returns a boolean that is exactly true when the job is currently in status "leased", the stored worker equals the given worker, the stored token equals the given token, and now is strictly less than leaseUntil; otherwise it is false.

**Lease grant: transitions an eligible job (with attempts remaining, a strictly higher fencing token, and a positive TTL) to leased, assigns the worker and deadline, records the new token, and increments attempts.** — `issueLease`
```
issueLease(j: Job, worker: string, nextToken: number, now: number, leaseTtl: number): Job
  requires isEligible(j, now) && j.attempts < j.maxAttempts && nextToken > j.token && leaseTtl > 0
  ensures \result === { ...j, status: "leased", worker, leaseUntil: now + leaseTtl, token: nextToken, attempts: j.attempts + 1 }
```
- Back-translation: This function returns a new Job value. The preconditions require that the input job is eligible at time now, that its attempts count is less than maxAttempts, that nextToken is greater than the current token, and that leaseTtl is positive. The postcondition says the result is exactly j with status changed to "leased", worker set to the given worker, leaseUntil set to now + leaseTtl, token set to nextToken, and attempts incremented by 1.

**Lease heartbeat: extends a valid lease's deadline by a positive TTL without altering any other job field.** — `renewLease`
```
renewLease(j: Job, worker: string, token: number, now: number, leaseTtl: number): Job
  requires canAcceptToken(j, worker, token, now) && leaseTtl > 0
  ensures \result === { ...j, leaseUntil: now + leaseTtl }
```
- Back-translation: This function returns a new Job value. The preconditions require that the given worker and token are acceptable for j at time now, and that leaseTtl is positive. The postcondition says the result is exactly j with only leaseUntil changed to now + leaseTtl.

**Job completion: for a valid active lease, marks the job done and clears its worker and lease deadline while leaving other fields unchanged.** — `completeJob`
```
completeJob(j: Job, worker: string, token: number, now: number): Job
  requires canAcceptToken(j, worker, token, now)
  ensures \result === { ...j, status: "done", worker: "", leaseUntil: 0 }
```
- Back-translation: This function returns a new Job value. The precondition requires that the given worker and token are acceptable for j at time now. The postcondition says the result is exactly j with status set to "done", worker reset to the empty string, and leaseUntil reset to 0.

**Failure and retry policy: ends a leased job's lease (clearing worker and deadline), dead-lettering it once max attempts are reached or returning it to ready after the backoff delay.** — `expireOrFailJob`
```
expireOrFailJob(j: Job, now: number, backoff: number): Job
  requires j.status === "leased" && backoff >= 0
  ensures \result === (j.attempts >= j.maxAttempts ? { ...j, status: "dead", worker: "", leaseUntil: 0 } : { ...j, status: "ready", worker: "", leaseUntil: 0, visibleAt: now + backoff })
```
- Back-translation: This function returns a new Job value. The preconditions require that j.status is "leased" and backoff is nonnegative. The postcondition says the result is exactly one of two values depending on j.attempts >= j.maxAttempts. If that condition holds, the result is j with status set to "dead", worker reset to the empty string, and leaseUntil reset to 0. Otherwise, the result is j with status set to "ready", worker reset to the empty string, leaseUntil reset to 0, and visibleAt set to now + backoff.

**Job cancellation: transitions a ready or leased job to cancelled and clears its worker and lease deadline while leaving other fields unchanged.** — `cancelJob`
```
cancelJob(j: Job): Job
  requires j.status === "ready" || j.status === "leased"
  ensures \result === { ...j, status: "cancelled", worker: "", leaseUntil: 0 }
```
- Back-translation: This function returns a new Job value. The precondition requires that the job status is either "ready" or "leased". The postcondition says the result is exactly j with status set to "cancelled", worker reset to the empty string, and leaseUntil reset to 0.

**Expired-lease sweep: applies failure/retry to every leased job whose deadline has passed while leaving all other jobs untouched, leaving no expired leases behind.** — `reclaimExpired`
```
reclaimExpired(jobs: Job[], now: number, backoff: number): Job[]
  requires backoff >= 0
  ensures \result.length === jobs.length
  ensures forall(i, 0 <= i && i < jobs.length ==> (jobs[i].status === "leased" && now >= jobs[i].leaseUntil ? \result[i] === expireOrFailJob(jobs[i], now, backoff) : \result[i] === jobs[i]))
  ensures forall(i, 0 <= i && i < \result.length ==> !(\result[i].status === "leased" && now >= \result[i].leaseUntil))
```
- Back-translation: This function returns a jobs array. The precondition requires backoff to be nonnegative. The postconditions say the result has the same length as the input array. For each index i in the original array, if jobs[i] has status "leased" and now is at least jobs[i].leaseUntil, then result[i] is exactly expireOrFailJob(jobs[i], now, backoff); otherwise result[i] is exactly jobs[i]. The contract also says that in the result array, there is no index whose job is still "leased" with now at least its leaseUntil.

