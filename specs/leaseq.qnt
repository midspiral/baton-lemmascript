// LeaseQ — Multi-Actor Lease-Based Job Queue Protocol with Fencing Tokens
//
// Imports types, pure folds, *_requires, *_ensures, and bounded *_valid oracles
// generated from `src/queue.ts` by `lemmascript-quint`.
//
// Models real distributed hazards:
//   - Multiple workers claiming jobs by priority + FIFO tie-breaking
//   - Independent wall-clock `tick` vs. background `reclaim` sweeper
//   - Slow / partitioned "zombie" workers holding stale fencing tokens after
//     lease expiry, reclamation, or job cancellation
//   - Heartbeat lease renewals, explicit worker failures with retry backoff,
//     silent worker crashes, and max-attempts dead-lettering.

module leaseq {
  import queue_contracts.* from "../src/queue.contracts"

  pure val WORKERS = Set("w1", "w2")
  pure val KEYS = Set("k1", "k2", "k3")
  pure val PRIORITIES = Set(1, 2)
  pure val LEASE_TTL = 2
  pure val RETRY_BACKOFF = 1
  pure val MAX_ATTEMPTS = 2
  pure val MAX_JOBS = 3

  type Handle = {
    worker: str,
    jobId: int,
    token: int,
  }

  type Effect = {
    jobId: int,
    worker: str,
    token: int,
    committedAt: int,
    leaseUntil: int,
  }

  pure def indexById(js: List[Job], jid: int): int =
    js.indices().fold(-1, (acc, i) => if (acc == -1 and js[i].id == jid) i else acc)

  // ── Protocol state ──────────────────────────────────────────

  var now: int
  var nextJobId: int
  var nextToken: int
  var jobs: List[Job]
  var inFlight: Set[Handle]
  var committed: List[Effect]
  var contractsOk: bool
  // Ghost telemetry for invariants & non-vacuity witnesses
  var claimContractOk: bool
  var zombieRejects: int
  var cancelRaceRejects: int
  var heartbeatExtensions: int

  action init = all {
    now' = 0,
    nextJobId' = 1,
    nextToken' = 1,
    jobs' = [],
    inFlight' = Set(),
    committed' = [],
    contractsOk' = true,
    claimContractOk' = true,
    zombieRejects' = 0,
    cancelRaceRejects' = 0,
    heartbeatExtensions' = 0,
  }

  // Idempotent enqueue: uses LemmaScript's `findByKey_valid` oracle.
  action enqueue(key: str, priority: int): bool = {
    val foundSet = findByKey_valid(jobs, key)
    all {
      jobs.length() < MAX_JOBS,
      foundSet.size() > 0,
      nondet existing = foundSet.oneOf()
      if (existing >= 0) {
        // Deduplicated: key already exists, no-op.
        all {
          now' = now,
          nextJobId' = nextJobId,
          nextToken' = nextToken,
          jobs' = jobs,
          inFlight' = inFlight,
          committed' = committed,
          contractsOk' = contractsOk,
          claimContractOk' = claimContractOk,
          zombieRejects' = zombieRejects,
          cancelRaceRejects' = cancelRaceRejects,
          heartbeatExtensions' = heartbeatExtensions,
        }
      } else {
        val j = {
          id: nextJobId,
          key: key,
          priority: priority,
          visibleAt: now,
          attempts: 0,
          maxAttempts: MAX_ATTEMPTS,
          status: "ready",
          worker: "",
          leaseUntil: 0,
          token: 0,
        }
        all {
          now' = now,
          nextJobId' = nextJobId + 1,
          nextToken' = nextToken,
          jobs' = jobs.append(j),
          inFlight' = inFlight,
          committed' = committed,
          contractsOk' = contractsOk,
          claimContractOk' = claimContractOk,
          zombieRejects' = zombieRejects,
          cancelRaceRejects' = cancelRaceRejects,
          heartbeatExtensions' = heartbeatExtensions,
        }
      },
    }
  }

  // Worker claims highest-priority eligible job via LemmaScript's `pickNextReady_valid` oracle.
  action claim(worker: str): bool = {
    val validIdx = pickNextReady_valid(jobs, now)
    all {
      validIdx.size() > 0,
      nondet idx = validIdx.oneOf()
      if (idx == -1) {
        // Verify ground-truth completeness: no eligible job was missed.
        val missed = jobs.indices().exists(i => isEligible(jobs[i], now))
        all {
          now' = now,
          nextJobId' = nextJobId,
          nextToken' = nextToken,
          jobs' = jobs,
          inFlight' = inFlight,
          committed' = committed,
          contractsOk' = contractsOk,
          claimContractOk' = (claimContractOk and not(missed)),
          zombieRejects' = zombieRejects,
          cancelRaceRejects' = cancelRaceRejects,
          heartbeatExtensions' = heartbeatExtensions,
        }
      } else {
        val j = jobs[idx]
        val tok = nextToken
        val reqOk = issueLease_requires(j, worker, tok, now, LEASE_TTL)
        val leased = issueLease(j, worker, tok, now, LEASE_TTL)
        val ensOk = issueLease_ensures(j, worker, tok, now, LEASE_TTL, leased)
        // Verify ground-truth soundness & priority optimality against all eligible jobs.
        val optimalOk =
          isEligible(j, now) and
          jobs.indices().forall(i =>
            isEligible(jobs[i], now) implies (i == idx or outranksAt(j, idx, jobs[i], i))
          )
        val handle = { worker: worker, jobId: j.id, token: tok }
        all {
          now' = now,
          nextJobId' = nextJobId,
          nextToken' = tok + 1,
          jobs' = jobs.replaceAt(idx, leased),
          inFlight' = inFlight.union(Set(handle)),
          committed' = committed,
          contractsOk' = (contractsOk and reqOk and ensOk),
          claimContractOk' = (claimContractOk and optimalOk),
          zombieRejects' = zombieRejects,
          cancelRaceRejects' = cancelRaceRejects,
          heartbeatExtensions' = heartbeatExtensions,
        }
      },
    }
  }

  // In-flight worker attempts to renew its lease using `canAcceptToken_valid`.
  action heartbeat(h: Handle): bool = {
    val idx = indexById(jobs, h.jobId)
    all {
      h.in(inFlight),
      idx >= 0,
      val j = jobs[idx]
      val acceptSet = canAcceptToken_valid(j, h.worker, h.token, now)
      all {
        acceptSet.size() > 0,
        nondet ok = acceptSet.oneOf()
        if (ok) {
          val reqOk = renewLease_requires(j, h.worker, h.token, now, LEASE_TTL)
          val renewed = renewLease(j, h.worker, h.token, now, LEASE_TTL)
          val ensOk = renewLease_ensures(j, h.worker, h.token, now, LEASE_TTL, renewed)
          val extended = renewed.leaseUntil > j.leaseUntil
          all {
            now' = now,
            nextJobId' = nextJobId,
            nextToken' = nextToken,
            jobs' = jobs.replaceAt(idx, renewed),
            inFlight' = inFlight,
            committed' = committed,
            contractsOk' = (contractsOk and reqOk and ensOk),
            claimContractOk' = claimContractOk,
            zombieRejects' = zombieRejects,
            cancelRaceRejects' = cancelRaceRejects,
            heartbeatExtensions' = if (extended) heartbeatExtensions + 1 else heartbeatExtensions,
          }
        } else {
          // Stale or expired worker handle rejected; worker drops its handle.
          all {
            now' = now,
            nextJobId' = nextJobId,
            nextToken' = nextToken,
            jobs' = jobs,
            inFlight' = inFlight.exclude(Set(h)),
            committed' = committed,
            contractsOk' = contractsOk,
            claimContractOk' = claimContractOk,
            zombieRejects' = zombieRejects,
            cancelRaceRejects' = cancelRaceRejects,
            heartbeatExtensions' = heartbeatExtensions,
          }
        },
      },
    }
  }

  // In-flight worker finishes work and attempts fenced commit + completion.
  action complete(h: Handle): bool = {
    val idx = indexById(jobs, h.jobId)
    all {
      h.in(inFlight),
      idx >= 0,
      val j = jobs[idx]
      val acceptSet = canAcceptToken_valid(j, h.worker, h.token, now)
      all {
        acceptSet.size() > 0,
        nondet ok = acceptSet.oneOf()
        if (ok) {
          val reqOk = completeJob_requires(j, h.worker, h.token, now)
          val doneJob = completeJob(j, h.worker, h.token, now)
          val ensOk = completeJob_ensures(j, h.worker, h.token, now, doneJob)
          val eff = {
            jobId: j.id,
            worker: h.worker,
            token: h.token,
            committedAt: now,
            leaseUntil: j.leaseUntil,
          }
          all {
            now' = now,
            nextJobId' = nextJobId,
            nextToken' = nextToken,
            jobs' = jobs.replaceAt(idx, doneJob),
            inFlight' = inFlight.exclude(Set(h)),
            committed' = committed.append(eff),
            contractsOk' = (contractsOk and reqOk and ensOk),
            claimContractOk' = claimContractOk,
            zombieRejects' = zombieRejects,
            cancelRaceRejects' = cancelRaceRejects,
            heartbeatExtensions' = heartbeatExtensions,
          }
        } else {
          val isZombie = j.token > h.token or (j.status == "leased" and now >= j.leaseUntil)
          val isCancelRace = j.status == "cancelled"
          all {
            now' = now,
            nextJobId' = nextJobId,
            nextToken' = nextToken,
            jobs' = jobs,
            inFlight' = inFlight.exclude(Set(h)),
            committed' = committed,
            contractsOk' = contractsOk,
            claimContractOk' = claimContractOk,
            zombieRejects' = if (isZombie) zombieRejects + 1 else zombieRejects,
            cancelRaceRejects' = if (isCancelRace) cancelRaceRejects + 1 else cancelRaceRejects,
            heartbeatExtensions' = heartbeatExtensions,
          }
        },
      },
    }
  }

  // In-flight worker explicitly fails / nacks a job (schedules retry backoff or dead-letter).
  action failWork(h: Handle): bool = {
    val idx = indexById(jobs, h.jobId)
    all {
      h.in(inFlight),
      idx >= 0,
      val j = jobs[idx]
      val acceptSet = canAcceptToken_valid(j, h.worker, h.token, now)
      all {
        acceptSet.size() > 0,
        nondet ok = acceptSet.oneOf()
        if (ok) {
          val reqOk = expireOrFailJob_requires(j, now, RETRY_BACKOFF)
          val failed = expireOrFailJob(j, now, RETRY_BACKOFF)
          val ensOk = expireOrFailJob_ensures(j, now, RETRY_BACKOFF, failed)
          all {
            now' = now,
            nextJobId' = nextJobId,
            nextToken' = nextToken,
            jobs' = jobs.replaceAt(idx, failed),
            inFlight' = inFlight.exclude(Set(h)),
            committed' = committed,
            contractsOk' = (contractsOk and reqOk and ensOk),
            claimContractOk' = claimContractOk,
            zombieRejects' = zombieRejects,
            cancelRaceRejects' = cancelRaceRejects,
            heartbeatExtensions' = heartbeatExtensions,
          }
        } else {
          all {
            now' = now,
            nextJobId' = nextJobId,
            nextToken' = nextToken,
            jobs' = jobs,
            inFlight' = inFlight.exclude(Set(h)),
            committed' = committed,
            contractsOk' = contractsOk,
            claimContractOk' = claimContractOk,
            zombieRejects' = zombieRejects,
            cancelRaceRejects' = cancelRaceRejects,
            heartbeatExtensions' = heartbeatExtensions,
          }
        },
      },
    }
  }

  // Cancel a ready or leased job (any in-flight worker becomes a zombie).
  action cancel(jobId: int): bool = {
    val idx = indexById(jobs, jobId)
    all {
      idx >= 0,
      val j = jobs[idx]
      all {
        j.status == "ready" or j.status == "leased",
        val reqOk = cancelJob_requires(j)
        val cancelled = cancelJob(j)
        val ensOk = cancelJob_ensures(j, cancelled)
        all {
          now' = now,
          nextJobId' = nextJobId,
          nextToken' = nextToken,
          jobs' = jobs.replaceAt(idx, cancelled),
          inFlight' = inFlight,
          committed' = committed,
          contractsOk' = (contractsOk and reqOk and ensOk),
          claimContractOk' = claimContractOk,
          zombieRejects' = zombieRejects,
          cancelRaceRejects' = cancelRaceRejects,
          heartbeatExtensions' = heartbeatExtensions,
        },
      },
    }
  }

  // Silent worker crash: handle disappears without acking (lease must expire to recover).
  action workerCrash(h: Handle): bool = all {
    h.in(inFlight),
    now' = now,
    nextJobId' = nextJobId,
    nextToken' = nextToken,
    jobs' = jobs,
    inFlight' = inFlight.exclude(Set(h)),
    committed' = committed,
    contractsOk' = contractsOk,
    claimContractOk' = claimContractOk,
    zombieRejects' = zombieRejects,
    cancelRaceRejects' = cancelRaceRejects,
    heartbeatExtensions' = heartbeatExtensions,
  }

  // Advance wall-clock independently of the background sweeper.
  action tick: bool = all {
    now' = now + 1,
    nextJobId' = nextJobId,
    nextToken' = nextToken,
    jobs' = jobs,
    inFlight' = inFlight,
    committed' = committed,
    contractsOk' = contractsOk,
    claimContractOk' = claimContractOk,
    zombieRejects' = zombieRejects,
    cancelRaceRejects' = cancelRaceRejects,
    heartbeatExtensions' = heartbeatExtensions,
  }

  // Background lease-reclamation sweeper via LemmaScript's `reclaimExpired`.
  action reclaim: bool = {
    val hasExpired = jobs.indices().exists(i => jobs[i].status == "leased" and now >= jobs[i].leaseUntil)
    val reqOk = reclaimExpired_requires(jobs, now, RETRY_BACKOFF)
    val nextJobs = reclaimExpired(jobs, now, RETRY_BACKOFF)
    val ensOk = reclaimExpired_ensures(jobs, now, RETRY_BACKOFF, nextJobs)
    all {
      hasExpired,
      now' = now,
      nextJobId' = nextJobId,
      nextToken' = nextToken,
      jobs' = nextJobs,
      inFlight' = inFlight,
      committed' = committed,
      contractsOk' = (contractsOk and reqOk and ensOk),
      claimContractOk' = claimContractOk,
      zombieRejects' = zombieRejects,
      cancelRaceRejects' = cancelRaceRejects,
      heartbeatExtensions' = heartbeatExtensions,
    }
  }

  action step = any {
    nondet k = KEYS.oneOf()
    nondet prio = PRIORITIES.oneOf()
    enqueue(k, prio),
    nondet w = WORKERS.oneOf()
    claim(w),
    all {
      inFlight.size() > 0,
      nondet h = inFlight.oneOf()
      heartbeat(h),
    },
    all {
      inFlight.size() > 0,
      nondet h = inFlight.oneOf()
      complete(h),
    },
    all {
      inFlight.size() > 0,
      nondet h = inFlight.oneOf()
      failWork(h),
    },
    all {
      jobs.length() > 0,
      nondet i = jobs.indices().oneOf()
      cancel(jobs[i].id),
    },
    all {
      inFlight.size() > 0,
      nondet h = inFlight.oneOf()
      workerCrash(h),
    },
    tick,
    reclaim,
  }

  // ── Safety Invariants ───────────────────────────────────────

  // 1. Every LemmaScript contract and exact job-state conservation held.
  val ContractsAndConservationInv =
    contractsOk and claimContractOk and jobConservation_ensures(jobs, true)

  // 2. Idempotency keys are unique across the queue.
  val UniqueKeyInv =
    jobs.indices().forall(i =>
      jobs.indices().forall(j => i == j or jobs[i].key != jobs[j].key)
    )

  // 3. At-most-once fenced commit: no duplicate commits, no post-expiry commits,
  //    no commits on cancelled/dead/ready jobs, and every committed token matches.
  val AtMostOnceCommitInv =
    committed.indices().forall(i =>
      committed.indices().forall(j => i == j or committed[i].jobId != committed[j].jobId)
    ) and
    committed.indices().forall(i => {
      val eff = committed[i]
      val idx = indexById(jobs, eff.jobId)
      idx >= 0 and {
        val j = jobs[idx]
        j.status == "done" and
        eff.token == j.token and
        eff.token > 0 and
        eff.committedAt < eff.leaseUntil
      }
    })

  // 4. Fencing tokens are strictly bounded by nextToken and distinct across jobs.
  val FencingMonotonicInv =
    jobs.indices().forall(i =>
      0 <= jobs[i].token and jobs[i].token < nextToken
    ) and
    jobs.indices().forall(i =>
      jobs.indices().forall(j =>
        (i == j) or (jobs[i].token == 0) or (jobs[i].token != jobs[j].token)
      )
    )

  // 5. Retry-attempt bounds and lease field consistency.
  val AttemptsAndLifecycleInv =
    jobs.indices().forall(i => {
      val j = jobs[i]
      0 <= j.attempts and j.attempts <= j.maxAttempts and
      (j.status == "dead" implies j.attempts == j.maxAttempts) and
      (j.status == "ready" implies j.attempts < j.maxAttempts) and
      (j.status == "leased" implies (j.worker != "" and j.token > 0 and j.attempts >= 1)) and
      (j.status != "leased" implies (j.worker == "" and j.leaseUntil == 0))
    })

  val SafetyInv =
    ContractsAndConservationInv and
    UniqueKeyInv and
    AtMostOnceCommitInv and
    FencingMonotonicInv and
    AttemptsAndLifecycleInv

  // ── Non-vacuity Witnesses ───────────────────────────────────

  val zombieCompleteRejectedWitness = zombieRejects >= 1 and countDone(jobs) >= 1
  val deadLetterWitness = countDead(jobs) >= 1
  val cancelRaceWitness = cancelRaceRejects >= 1
  val heartbeatExtensionWitness = heartbeatExtensions >= 1 and countDone(jobs) >= 1

  // ── Executable Protocol Scenarios (quint test --main=leaseq) ──

  run zombieFencingRejectedTest = {
    init
      .then(enqueue("k1", 2))
      .then(claim("w1"))                                       // token 1, leaseUntil = 2
      .then(tick)
      .then(tick)                                              // now = 2: w1's lease expired!
      .then(reclaim)                                           // visibleAt = 2 + 1 = 3
      .then(tick)                                              // now = 3: ready again
      .then(claim("w2"))                                       // token 2, leaseUntil = 5
      .then(complete({ worker: "w1", jobId: 1, token: 1 }))    // ZOMBIE w1 rejected!
      .then(complete({ worker: "w2", jobId: 1, token: 2 }))    // w2 commits once!
      .expect(SafetyInv)
      .expect(zombieRejects == 1)
      .expect(committed.length() == 1)
      .expect(committed[0].worker == "w2" and committed[0].token == 2)
  }

  run deadLetterAfterRetriesTest = {
    init
      .then(enqueue("k1", 1))
      .then(claim("w1"))                                       // attempt 1
      .then(failWork({ worker: "w1", jobId: 1, token: 1 }))    // backoff -> visibleAt = 1
      .then(tick)
      .then(claim("w2"))                                       // attempt 2 (== MAX_ATTEMPTS)
      .then(workerCrash({ worker: "w2", jobId: 1, token: 2 })) // silent crash
      .then(tick)
      .then(tick)                                              // lease expired
      .then(reclaim)                                           // -> dead-letter!
      .expect(SafetyInv)
      .expect(countDead(jobs) == 1)
      .expect(committed.length() == 0)
  }

  run heartbeatAndCancelRaceTest = {
    init
      .then(enqueue("k1", 1))
      .then(enqueue("k2", 2))
      .then(claim("w1"))                                       // claims higher-priority k2 (jobId 2)
      .then(tick)
      .then(heartbeat({ worker: "w1", jobId: 2, token: 1 }))   // extends leaseUntil 2 -> 3
      .then(tick)
      .then(complete({ worker: "w1", jobId: 2, token: 1 }))    // succeeds at now = 2 < 3!
      .then(claim("w2"))                                       // claims k1 (jobId 1)
      .then(cancel(1))                                         // cancelled while w2 in flight
      .then(complete({ worker: "w2", jobId: 1, token: 2 }))    // late complete rejected!
      .expect(SafetyInv)
      .expect(heartbeatExtensions == 1)
      .expect(cancelRaceRejects == 1)
      .expect(countDone(jobs) == 1 and countCancelled(jobs) == 1)
  }
}
