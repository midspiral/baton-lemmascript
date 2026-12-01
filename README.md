# Baton — Verified Lease-Based Job Queue with Fencing Tokens

A greenfield case study built from day 1 on [LemmaScript](https://github.com/midspiral/LemmaScript) + [`lemmascript-quint`](https://github.com/midspiral/lemmascript-quint) + [Quint](https://quint-lang.org/), complete with an interactive web showcase driving the verified async `JobBroker`.

Try the interactive demo: [midspiral.github.io/baton-lemmascript](https://midspiral.github.io/baton-lemmascript/).

Read [DESIGN.md](DESIGN.md) for the four-layer verification architecture, symmetric bug matrix, contract-mutation findings (including sub-conjunct mutation on `canAcceptToken`), and explicit trust boundary.

## Try the Interactive Web App

```sh
npm install
npm run dev
```

Open the local URL printed by Vite to enqueue jobs, spawn workers, freeze workers into real split-brain zombies, step or auto-run the clock, reclaim expired leases, and fire stale fencing tokens at the broker to watch `canAcceptToken` reject them in real time.

## Division of Labor

1. **Unbounded Pure Core ([src/queue.ts](src/queue.ts) → LemmaScript / Dafny, 40 VCs, 0 errors):**
   - Exact 5-state job conservation (`ready + leased + done + dead + cancelled === jobs.length`) for all queue lengths $N \ge 0$.
   - Sound, priority/FIFO-optimal, complete job selection (`pickNextReady`).
   - Sound, leftmost, complete idempotency-key deduplication (`findByKey`).
   - Fencing-token & lease-deadline admission (`canAcceptToken`), transitions (`issueLease`, `renewLease`, `completeJob`, `expireOrFailJob`, `cancelJob`), and expired-lease reclamation (`reclaimExpired`).
2. **Generated Quint Contract Seam ([src/queue.contracts.qnt](src/queue.contracts.qnt) via `lemmascript-quint`):**
   - Zero duplicated queue logic in Quint: exports types, structural `foldl` helpers (`count*`, `reclaimExpired`), `*_requires` / `*_ensures`, and bounded nondeterministic oracles (`pickNextReady_valid`, `findByKey_valid`, `canAcceptToken_valid`).
3. **Multi-Actor Temporal Protocol ([specs/baton.qnt](specs/baton.qnt) → Quint):**
   - Models concurrent workers, independent wall-clock `tick` vs. `reclaim`, silent worker crashes, zombie workers attempting late commits with stale fencing tokens, heartbeats, retry backoff, cancellation races, and max-attempts dead-lettering.
   - Verifies `AtMostOnceCommitInv`, `FencingMonotonicInv`, `UniqueKeyInv`, `ContractsAndConservationInv`, and `AttemptsAndLifecycleInv`, plus 4 non-vacuity witnesses and 3 `quint test` scenarios.
4. **Async Production Runtime ([src/broker.ts](src/broker.ts), [src/store.ts](src/store.ts)) + Async Model-Based Testing (MBT) ([test/mbt.ts](test/mbt.ts)):**
   - Injectable `Clock`, `AsyncJobStore`, and `AsyncEffectSink` interfaces driven step-by-step by `lemmascript-quint/connect` (`60 traces / 1,860 async steps`, 0 diffs, 100% action coverage).

## Commands

```sh
npm run dev           # Interactive Baton web app (Vite)
npm run build         # Typecheck + production bundle
npm run verify:core   # Dafny verification of src/queue.ts (40 VCs)
npm run quint:check   # lemmascript-quint check + quint test + 1,000-trace simulation + witnesses
npm test              # Async runtime & 200-job scaling unit tests
npm run test:mbt      # 60 traces / 1,860 async steps via lemmascript-quint/connect
npm run test:mutate   # Clause-by-clause contract mutation suite via lemmascript-quint
npm run verify:all    # Everything end-to-end
```
