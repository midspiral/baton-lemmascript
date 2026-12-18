# Guarantees: src/queue.ts

Generated: 2026-12-18

> Verification is **assumed** (run `lsc check` to discharge the proofs). This report vets only that each `//@ contract` faithfully describes its formal `requires`/`ensures`, via claimcheck's blind round-trip.

## Coverage

- **19** backed contracts: 19 confirmed, 0 disputed
- **0** gaps (contract with no formal spec behind it)

## Claimcheck Results

| Function | Contract | Status |
|----------|----------|--------|
| `countReady` | Returns a number between 0 and jobs.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause). | ✅ confirmed |
| `countLeased` | Returns a number between 0 and jobs.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause). | ✅ confirmed |
| `countDone` | Returns a number between 0 and jobs.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause). | ✅ confirmed |
| `countDead` | Returns a number between 0 and jobs.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause). | ✅ confirmed |
| `countCancelled` | Returns a number between 0 and jobs.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause). | ✅ confirmed |
| `jobConservation` | Establishes that countReady, countLeased, countDone, countDead, and countCancelled sum to jobs.length (the boolean return value itself is not constrained). | ✅ confirmed |
| `isEligible` | Returns true if and only if job j has status "ready" and visibleAt <= now. | ✅ confirmed |
| `outranksAt` | Returns true if and only if job a has higher priority than job b, or equal priority with a smaller index (ai < bi). | ✅ confirmed |
| `pickBestFrom` | Given idx in [0, jobs.length] and best holding either -1 (if no job before idx is eligible) or the highest-ranked eligible index before idx, returns an eligible index in jobs that outranks all other eligible jobs, or -1 if no job in jobs is eligible. | ✅ confirmed |
| `pickNextReady` | Returns the index of an eligible job in jobs that outranks every other eligible job at time now, or -1 if no job is eligible. | ✅ confirmed |
| `findByKeyFrom` | Starting at index idx (0 <= idx <= jobs.length), returns the smallest index at or after idx whose job has the given key, or -1 if no job from idx onward matches. | ✅ confirmed |
| `findByKey` | Returns the smallest index in jobs whose job has the given key, or -1 if no job has that key. | ✅ confirmed |
| `canAcceptToken` | Returns true if and only if job j is "leased", owned by worker, matches token, and has now < j.leaseUntil. | ✅ confirmed |
| `issueLease` | Given an eligible job with attempts < maxAttempts, nextToken > j.token, and leaseTtl > 0, returns a copy of j with status "leased", worker set, leaseUntil = now + leaseTtl, token = nextToken, and attempts incremented by 1. | ✅ confirmed |
| `renewLease` | Given a job accepting (worker, token) at time now and leaseTtl > 0, returns a copy of j with leaseUntil updated to now + leaseTtl and all other fields unchanged. | ✅ confirmed |
| `completeJob` | Given a job accepting (worker, token) at time now, returns a copy of j with status "done", worker cleared to "", leaseUntil set to 0, and all other fields unchanged. | ✅ confirmed |
| `expireOrFailJob` | Given a "leased" job and backoff >= 0, clears worker to "" and leaseUntil to 0, setting status to "dead" if attempts >= maxAttempts or to "ready" with visibleAt = now + backoff otherwise, leaving all other fields unchanged. | ✅ confirmed |
| `cancelJob` | Given a job with status "ready" or "leased", returns a copy of j with status "cancelled", worker cleared to "", leaseUntil set to 0, and all other fields unchanged. | ✅ confirmed |
| `reclaimExpired` | Given backoff >= 0, returns a same-length job list replacing every "leased" job with now >= leaseUntil by expireOrFailJob(job, now, backoff) while leaving all other jobs unchanged, ensuring no remaining job in the result is "leased" with now >= leaseUntil. | ✅ confirmed |

## Confirmed Guarantees

**Returns a number between 0 and jobs.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).** — `countReady`
```
countReady(jobs: Job[]): number
  ensures 0 <= \result && \result <= jobs.length
```
- Back-translation: This function returns a number between 0 and the length of the jobs array, inclusive.

**Returns a number between 0 and jobs.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).** — `countLeased`
```
countLeased(jobs: Job[]): number
  ensures 0 <= \result && \result <= jobs.length
```
- Back-translation: This function returns a number between 0 and the length of the jobs array, inclusive.

**Returns a number between 0 and jobs.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).** — `countDone`
```
countDone(jobs: Job[]): number
  ensures 0 <= \result && \result <= jobs.length
```
- Back-translation: This function returns a number between 0 and the length of the jobs array, inclusive.

**Returns a number between 0 and jobs.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).** — `countDead`
```
countDead(jobs: Job[]): number
  ensures 0 <= \result && \result <= jobs.length
```
- Back-translation: This function returns a number between 0 and the length of the jobs array, inclusive.

**Returns a number between 0 and jobs.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).** — `countCancelled`
```
countCancelled(jobs: Job[]): number
  ensures 0 <= \result && \result <= jobs.length
```
- Back-translation: This function returns a number between 0 and the length of the jobs array, inclusive.

**Establishes that countReady, countLeased, countDone, countDead, and countCancelled sum to jobs.length (the boolean return value itself is not constrained).** — `jobConservation`
```
jobConservation(jobs: Job[]): boolean
  ensures countReady(jobs) + countLeased(jobs) + countDone(jobs) + countDead(jobs) + countCancelled(jobs) === jobs.length
```
- Back-translation: This boolean-valued function is guaranteed to satisfy that the sum of countReady, countLeased, countDone, countDead, and countCancelled on the same jobs array is exactly jobs.length.

**Returns true if and only if job j has status "ready" and visibleAt <= now.** — `isEligible`
```
isEligible(j: Job, now: number): boolean
  ensures \result === (j.status === "ready" && j.visibleAt <= now)
```
- Back-translation: This function returns true exactly when the job's status is "ready" and its visibleAt field is at most now; otherwise it returns false.

**Returns true if and only if job a has higher priority than job b, or equal priority with a smaller index (ai < bi).** — `outranksAt`
```
outranksAt(a: Job, ai: number, b: Job, bi: number): boolean
  ensures \result === (a.priority > b.priority || (a.priority === b.priority && ai < bi))
```
- Back-translation: This function returns true exactly when a has strictly higher priority than b, or they have equal priority and ai is smaller than bi.

**Given idx in [0, jobs.length] and best holding either -1 (if no job before idx is eligible) or the highest-ranked eligible index before idx, returns an eligible index in jobs that outranks all other eligible jobs, or -1 if no job in jobs is eligible.** — `pickBestFrom`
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
- Back-translation: Given a prefix of the array already summarized by idx and best, this function returns either -1 or an index of an eligible job in the whole array. If it returns an index, that job is eligible at time now and outranks every other eligible job in the whole array, except itself. If it returns -1, then there are no eligible jobs anywhere in the array.

**Returns the index of an eligible job in jobs that outranks every other eligible job at time now, or -1 if no job is eligible.** — `pickNextReady`
```
pickNextReady(jobs: Job[], now: number): number
  ensures \result === -1 || (0 <= \result && \result < jobs.length)
  ensures \result >= 0 ==> isEligible(jobs[\result], now)
  ensures \result >= 0 ==> forall(i, 0 <= i && i < jobs.length && isEligible(jobs[i], now) ==> i === \result || outranksAt(jobs[\result], \result, jobs[i], i))
  ensures \result === -1 ==> forall(i, 0 <= i && i < jobs.length ==> !isEligible(jobs[i], now))
```
- Back-translation: This function returns either -1 or an index of an eligible job in the array. If it returns an index, that job is eligible at time now and outranks every other eligible job in the array, except itself. If it returns -1, then there are no eligible jobs in the array.

**Starting at index idx (0 <= idx <= jobs.length), returns the smallest index at or after idx whose job has the given key, or -1 if no job from idx onward matches.** — `findByKeyFrom`
```
findByKeyFrom(jobs: Job[], key: string, idx: number): number
  requires 0 <= idx && idx <= jobs.length
  ensures \result === -1 || (idx <= \result && \result < jobs.length)
  ensures \result >= 0 ==> jobs[\result].key === key
  ensures \result >= 0 ==> forall(i, idx <= i && i < \result ==> jobs[i].key !== key)
  ensures \result === -1 ==> forall(i, idx <= i && i < jobs.length ==> jobs[i].key !== key)
```
- Back-translation: Starting from index idx, this function returns either -1 or the first position at or after idx whose job key equals the given key.

**Returns the smallest index in jobs whose job has the given key, or -1 if no job has that key.** — `findByKey`
```
findByKey(jobs: Job[], key: string): number
  ensures \result === -1 || (0 <= \result && \result < jobs.length)
  ensures \result >= 0 ==> jobs[\result].key === key
  ensures \result >= 0 ==> forall(i, 0 <= i && i < \result ==> jobs[i].key !== key)
  ensures \result === -1 ==> forall(i, 0 <= i && i < jobs.length ==> jobs[i].key !== key)
```
- Back-translation: This function returns either -1 or the first position in the array whose job key equals the given key.

**Returns true if and only if job j is "leased", owned by worker, matches token, and has now < j.leaseUntil.** — `canAcceptToken`
```
canAcceptToken(j: Job, worker: string, token: number, now: number): boolean
  ensures \result === (j.status === "leased" && j.worker === worker && j.token === token && now < j.leaseUntil)
```
- Back-translation: This function returns true exactly when the job is in status "leased", the worker matches, the token matches, and now is strictly less than leaseUntil.

**Given an eligible job with attempts < maxAttempts, nextToken > j.token, and leaseTtl > 0, returns a copy of j with status "leased", worker set, leaseUntil = now + leaseTtl, token = nextToken, and attempts incremented by 1.** — `issueLease`
```
issueLease(j: Job, worker: string, nextToken: number, now: number, leaseTtl: number): Job
  requires isEligible(j, now) && j.attempts < j.maxAttempts && nextToken > j.token && leaseTtl > 0
  ensures \result === { ...j, status: "leased", worker, leaseUntil: now + leaseTtl, token: nextToken, attempts: j.attempts + 1 }
```
- Back-translation: If the input job is eligible at time now, has attempts strictly less than maxAttempts, the next token is strictly greater than the current token, and leaseTtl is positive, then this function returns exactly the record obtained from j by setting status to "leased", worker to the given worker, leaseUntil to now + leaseTtl, token to nextToken, and attempts to j.attempts + 1.

**Given a job accepting (worker, token) at time now and leaseTtl > 0, returns a copy of j with leaseUntil updated to now + leaseTtl and all other fields unchanged.** — `renewLease`
```
renewLease(j: Job, worker: string, token: number, now: number, leaseTtl: number): Job
  requires canAcceptToken(j, worker, token, now) && leaseTtl > 0
  ensures \result === { ...j, leaseUntil: now + leaseTtl }
```
- Back-translation: If the job can accept the given worker/token at time now and leaseTtl is positive, then this function returns exactly the record obtained from j by changing only leaseUntil to now + leaseTtl.

**Given a job accepting (worker, token) at time now, returns a copy of j with status "done", worker cleared to "", leaseUntil set to 0, and all other fields unchanged.** — `completeJob`
```
completeJob(j: Job, worker: string, token: number, now: number): Job
  requires canAcceptToken(j, worker, token, now)
  ensures \result === { ...j, status: "done", worker: "", leaseUntil: 0 }
```
- Back-translation: If the job can accept the given worker/token at time now, then this function returns exactly the record obtained from j by setting status to "done", worker to the empty string, and leaseUntil to 0.

**Given a "leased" job and backoff >= 0, clears worker to "" and leaseUntil to 0, setting status to "dead" if attempts >= maxAttempts or to "ready" with visibleAt = now + backoff otherwise, leaving all other fields unchanged.** — `expireOrFailJob`
```
expireOrFailJob(j: Job, now: number, backoff: number): Job
  requires j.status === "leased" && backoff >= 0
  ensures \result === (j.attempts >= j.maxAttempts ? { ...j, status: "dead", worker: "", leaseUntil: 0 } : { ...j, status: "ready", worker: "", leaseUntil: 0, visibleAt: now + backoff })
```
- Back-translation: If the job is currently leased and backoff is nonnegative, then the result is exactly one of two records depending on whether attempts is at least maxAttempts: if so, the result is j with status set to "dead", worker set to the empty string, and leaseUntil set to 0; otherwise, the result is j with status set to "ready", worker set to the empty string, leaseUntil set to 0, and visibleAt set to now + backoff.

**Given a job with status "ready" or "leased", returns a copy of j with status "cancelled", worker cleared to "", leaseUntil set to 0, and all other fields unchanged.** — `cancelJob`
```
cancelJob(j: Job): Job
  requires j.status === "ready" || j.status === "leased"
  ensures \result === { ...j, status: "cancelled", worker: "", leaseUntil: 0 }
```
- Back-translation: If the job status is either "ready" or "leased", then this function returns exactly the record obtained from j by setting status to "cancelled", worker to the empty string, and leaseUntil to 0.

**Given backoff >= 0, returns a same-length job list replacing every "leased" job with now >= leaseUntil by expireOrFailJob(job, now, backoff) while leaving all other jobs unchanged, ensuring no remaining job in the result is "leased" with now >= leaseUntil.** — `reclaimExpired`
```
reclaimExpired(jobs: Job[], now: number, backoff: number): Job[]
  requires backoff >= 0
  ensures \result.length === jobs.length
  ensures forall(i, 0 <= i && i < jobs.length ==> (jobs[i].status === "leased" && now >= jobs[i].leaseUntil ? \result[i] === expireOrFailJob(jobs[i], now, backoff) : \result[i] === jobs[i]))
  ensures forall(i, 0 <= i && i < \result.length ==> !(\result[i].status === "leased" && now >= \result[i].leaseUntil))
```
- Back-translation: With nonnegative backoff, this function returns an array of the same length as jobs. At each index i, if jobs[i] is leased and now is at least its leaseUntil, then the result at i is exactly expireOrFailJob(jobs[i], now, backoff); otherwise the result at i is exactly the original jobs[i]. Also, in the result array there is no index whose job is still leased with an already expired lease.

