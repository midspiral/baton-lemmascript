import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { JobBroker, type BrokerConfig, type LeaseHandle } from "./broker.js";
import {
  canAcceptToken,
  countCancelled,
  countDead,
  countDone,
  countLeased,
  countReady,
  findByKey,
  jobConservation,
  pickNextReady,
  type Job,
  type JobStatus,
} from "./queue.js";
import { SCENARIOS, type ScenarioDef } from "./scenarios.js";
import {
  InMemoryAsyncEffectSink,
  InMemoryAsyncJobStore,
  ManualClock,
  type CommittedEffect,
} from "./store.js";

interface AuditEntry {
  id: number;
  time: number;
  kind: "ok" | "warn" | "reject" | "info";
  fn: string;
  message: string;
}

interface FlashBanner {
  kind: "ok" | "warn" | "reject" | "info";
  text: string;
}

interface SnapshotState {
  now: number;
  nextJobId: number;
  nextToken: number;
  jobs: Job[];
  committed: CommittedEffect[];
}

const DEFAULT_CONFIG: BrokerConfig = {
  leaseTtl: 4,
  retryBackoff: 1,
  maxAttempts: 3,
};

const SAMPLE_KEYS = [
  "charge-card-42",
  "invoice-pdf-91",
  "webhook-sync-7",
  "reconcile-eu",
  "send-receipt-18",
];

function handleId(h: LeaseHandle): string {
  return `${h.worker}:${h.jobId}:${h.token}`;
}

export default function App() {
  const [config, setConfig] = useState<BrokerConfig>(DEFAULT_CONFIG);
  const clockRef = useRef<ManualClock>(new ManualClock());
  const brokerRef = useRef<JobBroker>(
    new JobBroker(new InMemoryAsyncJobStore(), new InMemoryAsyncEffectSink(), clockRef.current, DEFAULT_CONFIG),
  );
  const playbookHandlesRef = useRef<Map<string, LeaseHandle>>(new Map());

  const [snap, setSnap] = useState<SnapshotState>({
    now: 0,
    nextJobId: 1,
    nextToken: 1,
    jobs: [],
    committed: [],
  });
  const [workers, setWorkers] = useState<string[]>(["worker-a", "worker-b", "worker-c"]);
  const [frozenWorkers, setFrozenWorkers] = useState<Record<string, boolean>>({});
  const [inFlight, setInFlight] = useState<LeaseHandle[]>([]);
  const [logs, setLogs] = useState<AuditEntry[]>([]);
  const [flash, setFlash] = useState<FlashBanner | null>(null);
  const logSeqRef = useRef(1);

  // Interactive playbook state
  const [activeScenario, setActiveScenario] = useState<ScenarioDef | null>(null);
  const [stepCursor, setStepCursor] = useState(0); // number of steps executed so far
  const [playingScenario, setPlayingScenario] = useState(false);
  const steppingRef = useRef(false);

  const [statusFilter, setStatusFilter] = useState<"all" | JobStatus>("all");
  const [autoTick, setAutoTick] = useState(false);

  // Enqueue form state
  const [keyInput, setKeyInput] = useState("order-101");
  const [priorityInput, setPriorityInput] = useState(3);

  const pushLog = useCallback((kind: AuditEntry["kind"], fn: string, message: string, timeOverride?: number) => {
    const entry: AuditEntry = {
      id: logSeqRef.current++,
      time: timeOverride ?? clockRef.current.now(),
      kind,
      fn,
      message,
    };
    setLogs((prev) => [entry, ...prev].slice(0, 80));
  }, []);

  const refresh = useCallback(async () => {
    const s = await brokerRef.current.getSnapshot();
    setSnap(s);
  }, []);

  const resetRuntime = useCallback(
    async (nextConfig: BrokerConfig, clearScenario = true) => {
      setAutoTick(false);
      setPlayingScenario(false);
      setConfig(nextConfig);
      const clock = new ManualClock();
      clockRef.current = clock;
      brokerRef.current = new JobBroker(
        new InMemoryAsyncJobStore(),
        new InMemoryAsyncEffectSink(),
        clock,
        nextConfig,
      );
      playbookHandlesRef.current = new Map();
      setWorkers(["worker-a", "worker-b", "worker-c"]);
      setFrozenWorkers({});
      setInFlight([]);
      setLogs([]);
      setFlash(null);
      setStatusFilter("all");
      if (clearScenario) {
        setActiveScenario(null);
        setStepCursor(0);
      }
      await refresh();
    },
    [refresh],
  );

  const runPlaybookStep = useCallback(
    async (scenario: ScenarioDef, idx: number) => {
      if (steppingRef.current || idx >= scenario.steps.length) return;
      steppingRef.current = true;
      try {
        const step = scenario.steps[idx];
        await step.run({
          broker: brokerRef.current,
          clock: clockRef.current,
          handles: playbookHandlesRef.current,
          addHandle(tag, h) {
            playbookHandlesRef.current.set(tag, h);
            setInFlight((prev) => [...prev, h]);
          },
          removeHandle(h) {
            setInFlight((prev) => prev.filter((item) => handleId(item) !== handleId(h)));
          },
          setFrozen(w, f) {
            setFrozenWorkers((prev) => ({ ...prev, [w]: f }));
          },
          log(kind, fn, message) {
            pushLog(kind, fn, message);
          },
          flash(b) {
            setFlash(b);
          },
        });
        setStepCursor(idx + 1);
        await refresh();
        if (idx + 1 >= scenario.steps.length) {
          setPlayingScenario(false);
        }
      } finally {
        steppingRef.current = false;
      }
    },
    [pushLog, refresh],
  );

  const selectScenario = useCallback(
    async (scenario: ScenarioDef, autoStart = false) => {
      await resetRuntime(scenario.config, false);
      setActiveScenario(scenario);
      setStepCursor(0);
      // Run step 1 immediately so the user sees the scenario kick off,
      // then either auto-play or let them step through one beat at a time.
      await runPlaybookStep(scenario, 0);
      if (autoStart) {
        setPlayingScenario(true);
      }
    },
    [resetRuntime, runPlaybookStep],
  );

  // Auto-advance timer when Play is active
  useEffect(() => {
    if (!playingScenario || !activeScenario) return;
    if (stepCursor >= activeScenario.steps.length) {
      setPlayingScenario(false);
      return;
    }
    const timer = window.setTimeout(() => {
      void runPlaybookStep(activeScenario, stepCursor);
    }, 1350);
    return () => window.clearTimeout(timer);
  }, [playingScenario, activeScenario, stepCursor, runPlaybookStep]);

  // Boot with Zombie Fencing Attack ready on step 1 so the stage is immediately clear.
  const bootedRef = useRef(false);
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    void selectScenario(SCENARIOS[0], false);
  }, [selectScenario]);

  const handleTick = useCallback(
    async (delta: number) => {
      const nextT = clockRef.current.tick(delta);
      pushLog("info", "clock.tick", `Clock advanced +${delta}s → t=${nextT}`, nextT);
      await refresh();
    },
    [pushLog, refresh],
  );

  useEffect(() => {
    if (!autoTick) return;
    const timer = window.setInterval(() => {
      void handleTick(1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [autoTick, handleTick]);

  const handleEnqueue = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = keyInput.trim();
    if (!trimmed) return;
    setPlayingScenario(false);
    const { job, deduplicated } = await brokerRef.current.enqueue(trimmed, priorityInput);
    if (deduplicated) {
      pushLog(
        "warn",
        "findByKey (dedup)",
        `Duplicate key "${trimmed}" → returned existing job #${job.id} (${job.status}) without double-enqueue`,
      );
      setFlash({ kind: "warn", text: `Idempotent dedup! "${trimmed}" already exists as job #${job.id}.` });
    } else {
      pushLog("ok", "enqueue", `Enqueued "${job.key}" (id #${job.id}, P${job.priority}, maxAttempts=${job.maxAttempts})`);
      const match = /^(.*?)(\d+)$/.exec(trimmed);
      if (match) {
        setKeyInput(`${match[1]}${Number(match[2]) + 1}`);
      }
    }
    await refresh();
  };

  const handleClaim = async (worker: string) => {
    setPlayingScenario(false);
    const handle = await brokerRef.current.claim(worker);
    if (!handle) {
      pushLog("info", "pickNextReady → -1", `${worker} found no eligible ready jobs at t=${clockRef.current.now()}`);
    } else {
      setInFlight((prev) => [...prev, handle]);
      const s = await brokerRef.current.getSnapshot();
      const job = s.jobs.find((j) => j.id === handle.jobId);
      pushLog(
        "ok",
        "pickNextReady → issueLease",
        `${worker} claimed "${job?.key ?? `#${handle.jobId}`}" with baton #${handle.token} (leaseUntil=${job?.leaseUntil})`,
      );
    }
    await refresh();
  };

  const handleHeartbeat = async (handle: LeaseHandle) => {
    setPlayingScenario(false);
    const ok = await brokerRef.current.heartbeat(handle);
    if (ok) {
      const s = await brokerRef.current.getSnapshot();
      const job = s.jobs.find((j) => j.id === handle.jobId);
      pushLog(
        "ok",
        "canAcceptToken → renewLease",
        `${handle.worker} renewed baton #${handle.token} → leaseUntil=${job?.leaseUntil}`,
      );
    } else {
      pushLog(
        "reject",
        "canAcceptToken → REJECTED",
        `FENCED heartbeat from ${handle.worker} (stale/expired baton #${handle.token} for job #${handle.jobId})`,
      );
      setFlash({ kind: "reject", text: `Heartbeat from ${handle.worker} rejected — baton #${handle.token} is stale.` });
      setInFlight((prev) => prev.filter((h) => handleId(h) !== handleId(handle)));
    }
    await refresh();
  };

  const handleComplete = async (handle: LeaseHandle) => {
    setPlayingScenario(false);
    const ok = await brokerRef.current.complete(handle);
    if (ok) {
      pushLog(
        "ok",
        "canAcceptToken → completeJob",
        `${handle.worker} committed effect for job #${handle.jobId} with baton #${handle.token}`,
      );
      setFlash({ kind: "ok", text: `${handle.worker} committed job #${handle.jobId} with valid baton #${handle.token}.` });
    } else {
      pushLog(
        "reject",
        "canAcceptToken → FENCED",
        `BLOCKED zombie complete from ${handle.worker} using stale baton #${handle.token} on job #${handle.jobId} — zero duplicate side effects`,
      );
      setFlash({
        kind: "reject",
        text: `FENCED OUT! ${handle.worker}'s stale baton #${handle.token} was rejected by canAcceptToken.`,
      });
    }
    setInFlight((prev) => prev.filter((h) => handleId(h) !== handleId(handle)));
    await refresh();
  };

  const handleFail = async (handle: LeaseHandle) => {
    setPlayingScenario(false);
    const ok = await brokerRef.current.failWork(handle);
    if (ok) {
      const s = await brokerRef.current.getSnapshot();
      const job = s.jobs.find((j) => j.id === handle.jobId);
      if (job?.status === "dead") {
        pushLog(
          "warn",
          "expireOrFailJob → dead",
          `${handle.worker} failed job #${handle.jobId} (${job.attempts}/${job.maxAttempts}) → moved to dead-letter`,
        );
      } else {
        pushLog(
          "warn",
          "expireOrFailJob → ready",
          `${handle.worker} failed job #${handle.jobId} → retry backoff until t=${job?.visibleAt}`,
        );
      }
    } else {
      pushLog(
        "reject",
        "canAcceptToken → FENCED",
        `Rejected failWork from ${handle.worker} with stale baton #${handle.token}`,
      );
    }
    setInFlight((prev) => prev.filter((h) => handleId(h) !== handleId(handle)));
    await refresh();
  };

  const handleCancel = async (job: Job) => {
    setPlayingScenario(false);
    const ok = await brokerRef.current.cancel(job.id);
    if (ok) {
      pushLog(
        "warn",
        "cancelJob",
        `Cancelled "${job.key}" (id #${job.id})${job.status === "leased" ? ` — ${job.worker}'s baton #${job.token} is now fenced out` : ""}`,
      );
    }
    await refresh();
  };

  const handleReclaim = async () => {
    setPlayingScenario(false);
    const expiredBefore = snap.jobs.filter((j) => j.status === "leased" && j.leaseUntil <= snap.now).length;
    await brokerRef.current.reclaim();
    if (expiredBefore > 0) {
      pushLog("warn", "reclaimExpired", `Reclaimed ${expiredBefore} expired lease${expiredBefore === 1 ? "" : "s"} at t=${snap.now}`);
    } else {
      pushLog("info", "reclaimExpired", `Sweep at t=${snap.now}: no expired leases`);
    }
    await refresh();
  };

  const handleCrashWorker = (worker: string) => {
    setPlayingScenario(false);
    const dropped = inFlight.filter((h) => h.worker === worker).length;
    setInFlight((prev) => prev.filter((h) => h.worker !== worker));
    setFrozenWorkers((prev) => ({ ...prev, [worker]: false }));
    pushLog(
      "warn",
      "workerCrash",
      `${worker} crashed silently (dropped ${dropped} local baton${dropped === 1 ? "" : "s"}; broker leases remain until expiry + reclaim)`,
    );
  };

  const handleAddWorker = () => {
    const nextLetter = String.fromCharCode(97 + workers.length);
    setWorkers((prev) => [...prev, `worker-${nextLetter}`]);
  };

  const handleConfigChange = async (field: keyof BrokerConfig, value: number) => {
    const clean = Math.max(field === "retryBackoff" ? 0 : 1, Math.min(20, Math.floor(value || 1)));
    const nextConfig = { ...config, [field]: clean };
    await resetRuntime(nextConfig, true);
    pushLog("info", "config", `Reset broker with leaseTtl=${nextConfig.leaseTtl}, retryBackoff=${nextConfig.retryBackoff}, maxAttempts=${nextConfig.maxAttempts}`);
  };

  // Live verified invariant computations directly via src/queue.ts
  const stats = useMemo(() => {
    const ready = countReady(snap.jobs);
    const leased = countLeased(snap.jobs);
    const done = countDone(snap.jobs);
    const dead = countDead(snap.jobs);
    const cancelled = countCancelled(snap.jobs);
    const conservationOk = jobConservation(snap.jobs) && ready + leased + done + dead + cancelled === snap.jobs.length;

    const uniqueKeysOk = snap.jobs.every((j, idx) => findByKey(snap.jobs, j.key) === idx);
    const committedJobIds = new Set(snap.committed.map((c) => c.jobId));
    const atMostOnceOk = committedJobIds.size === snap.committed.length && snap.committed.length === done;
    const monotonicOk = snap.jobs.every((j) => j.token < snap.nextToken) && snap.committed.every((c) => c.token < snap.nextToken);

    const nextPickIdx = pickNextReady(snap.jobs, snap.now);
    const expiredCount = snap.jobs.filter((j) => j.status === "leased" && j.leaseUntil <= snap.now).length;

    return {
      ready,
      leased,
      done,
      dead,
      cancelled,
      conservationOk,
      uniqueKeysOk,
      atMostOnceOk,
      monotonicOk,
      nextPickIdx,
      expiredCount,
    };
  }, [snap]);

  const filteredJobs = useMemo(() => {
    if (statusFilter === "all") return snap.jobs;
    return snap.jobs.filter((j) => j.status === statusFilter);
  }, [snap.jobs, statusFilter]);

  const jobById = useMemo(() => {
    const m = new Map<number, Job>();
    for (const j of snap.jobs) m.set(j.id, j);
    return m;
  }, [snap.jobs]);

  const nextStep = activeScenario && stepCursor < activeScenario.steps.length
    ? activeScenario.steps[stepCursor]
    : null;
  const lastStep = activeScenario && stepCursor > 0
    ? activeScenario.steps[stepCursor - 1]
    : null;

  return (
    <div className="app-shell">
      {/* ── Top Bar ── */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            #1
          </div>
          <div>
            <h1>Baton</h1>
            <p className="brand-sub">
              Verified Lease-Based Job Queue with Monotonic Fencing Tokens
            </p>
            <div className="proof-badges">
              <span className="proof-pill">
                Dafny <strong>40 VCs · 0 axioms</strong>
              </span>
              <span className="proof-pill">
                Quint <strong>1,000 traces · 4 witnesses</strong>
              </span>
              <span className="proof-pill">
                Async MBT <strong>1,860 steps</strong>
              </span>
            </div>
          </div>
        </div>

        <div className="clock-bar">
          <div className="clock-readout">
            <span className="clock-label">Clock</span>
            <span className="clock-value">t = {snap.now}</span>
          </div>
          <button className="btn" onClick={() => void handleTick(1)}>
            +1s
          </button>
          <button className="btn" onClick={() => void handleTick(3)}>
            +3s
          </button>
          <button
            className={`btn ${autoTick ? "btn-primary" : ""}`}
            onClick={() => setAutoTick((v) => !v)}
          >
            {autoTick ? "Pause Clock" : "Auto-tick"}
          </button>
          <button
            className={`btn ${stats.expiredCount > 0 ? "btn-baton btn-pulse" : ""}`}
            onClick={() => void handleReclaim()}
          >
            Reclaim Expired{stats.expiredCount > 0 ? ` (${stats.expiredCount})` : ""}
          </button>
          <button className="btn" onClick={() => void resetRuntime(config, true)}>
            Reset
          </button>
        </div>
      </header>

      {/* ── Live Verified Invariants Ribbon ── */}
      <section className="invariants-ribbon" aria-label="Live Verified Invariants">
        <div className="invariant-checks">
          <span className={`inv-chip ${stats.conservationOk ? "" : "failed"}`}>
            <span className="inv-dot" />
            jobConservation ({snap.jobs.length})
          </span>
          <span className={`inv-chip ${stats.uniqueKeysOk ? "" : "failed"}`}>
            <span className="inv-dot" />
            UniqueKeys
          </span>
          <span className={`inv-chip ${stats.atMostOnceOk ? "" : "failed"}`}>
            <span className="inv-dot" />
            AtMostOnceCommit ({snap.committed.length})
          </span>
          <span className={`inv-chip ${stats.monotonicOk ? "" : "failed"}`}>
            <span className="inv-dot" />
            MonotonicTokens (next #{snap.nextToken})
          </span>
        </div>

        <div className="conservation-counts">
          <span className="count-pill">ready {stats.ready}</span>
          <span>+</span>
          <span className="count-pill">leased {stats.leased}</span>
          <span>+</span>
          <span className="count-pill">done {stats.done}</span>
          <span>+</span>
          <span className="count-pill">dead {stats.dead}</span>
          <span>+</span>
          <span className="count-pill">cancelled {stats.cancelled}</span>
          <span>=</span>
          <strong>{snap.jobs.length}</strong>
        </div>
      </section>

      {/* ── Interactive Playbook Walkthroughs ── */}
      <section className="scenarios-section" aria-label="Interactive Playbooks">
        <div className="scenarios-row">
          <span className="scenarios-label">Playbooks</span>
          {SCENARIOS.map((sc) => (
            <button
              key={sc.id}
              className={`scenario-btn ${activeScenario?.id === sc.id ? "active" : ""}`}
              onClick={() => void selectScenario(sc, true)}
            >
              <span>{sc.title}</span>
              <span className="sc-tag">{sc.badge}</span>
            </button>
          ))}
        </div>

        {activeScenario && (
          <div className="scenario-callout">
            <div className="playbook-top">
              <div className="playbook-meta">
                <strong>{activeScenario.title}</strong>
                <span className="playbook-step-badge">
                  Step {stepCursor} / {activeScenario.steps.length}
                </span>
                <span className="panel-sub">{activeScenario.summary}</span>
              </div>

              <div className="playbook-controls">
                {nextStep ? (
                  <>
                    <button
                      className="btn btn-primary"
                      onClick={() => {
                        setPlayingScenario(false);
                        void runPlaybookStep(activeScenario, stepCursor);
                      }}
                    >
                      Next Step →
                    </button>
                    <button
                      className={`btn ${playingScenario ? "btn-baton" : ""}`}
                      onClick={() => setPlayingScenario((p) => !p)}
                    >
                      {playingScenario ? "Pause" : "Auto-Play"}
                    </button>
                  </>
                ) : (
                  <button
                    className="btn btn-primary"
                    onClick={() => void selectScenario(activeScenario, true)}
                  >
                    Replay Playbook
                  </button>
                )}
                <button
                  className="btn"
                  onClick={() => void selectScenario(activeScenario, false)}
                >
                  Restart
                </button>
              </div>
            </div>

            <div className="playbook-track">
              {activeScenario.steps.map((st, idx) => {
                const state = idx < stepCursor ? "done" : idx === stepCursor ? "next" : "todo";
                return (
                  <span key={idx} className={`step-pill ${state}`}>
                    <span className="step-num">{idx < stepCursor ? "✓" : idx + 1}</span>
                    <span>{st.title}</span>
                  </span>
                );
              })}
            </div>

            <div className="playbook-narration">
              {nextStep ? (
                <>
                  <strong>Up next ({stepCursor + 1}/{activeScenario.steps.length}):</strong>{" "}
                  <span>{nextStep.detail}</span>
                  <code>{nextStep.fn}</code>
                </>
              ) : lastStep ? (
                <>
                  <strong>Playbook complete:</strong>{" "}
                  <span>{lastStep.detail}</span>
                  <span>(Keep experimenting manually below, or pick another playbook.)</span>
                </>
              ) : null}
            </div>
          </div>
        )}

        {flash && (
          <div className={`flash-banner ${flash.kind}`} role="status">
            <span>{flash.text}</span>
            <button className="btn btn-sm" onClick={() => setFlash(null)}>
              Dismiss
            </button>
          </div>
        )}
      </section>

      {/* ── Main 3-Column Stage ── */}
      <main className="main-grid">
        {/* Column 1: Enqueue & Config */}
        <div>
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Enqueue Job</h2>
              <span className="panel-sub">findByKey · idempotent</span>
            </div>
            <div className="panel-body">
              <form onSubmit={(e) => void handleEnqueue(e)}>
                <div className="field">
                  <label htmlFor="job-key-input">
                    <span>Idempotency Key</span>
                    <span className="panel-sub">unique</span>
                  </label>
                  <input
                    id="job-key-input"
                    type="text"
                    value={keyInput}
                    onChange={(e) => setKeyInput(e.target.value)}
                    placeholder="e.g. charge-card-42"
                  />
                  <div className="quick-keys">
                    {SAMPLE_KEYS.map((k) => (
                      <button
                        key={k}
                        type="button"
                        className="chip-btn"
                        onClick={() => setKeyInput(k)}
                      >
                        {k}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="field">
                  <label>
                    <span>Priority</span>
                    <span className="panel-sub">higher picked first</span>
                  </label>
                  <div className="priority-row">
                    {[1, 2, 3, 4, 5].map((p) => (
                      <button
                        key={p}
                        type="button"
                        className={`prio-btn ${priorityInput === p ? "selected" : ""}`}
                        onClick={() => setPriorityInput(p)}
                      >
                        P{p}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: "flex", gap: 8 }}>
                  <button type="submit" className="btn btn-primary" style={{ flex: 1 }}>
                    Enqueue Job
                  </button>
                  {snap.jobs.length > 0 && (
                    <button
                      type="button"
                      className="btn"
                      title="Submit the first job's key again to test idempotent deduplication"
                      onClick={() => {
                        const existingKey = snap.jobs[0].key;
                        setKeyInput(existingKey);
                        void brokerRef.current.enqueue(existingKey, priorityInput).then(async ({ job }) => {
                          pushLog(
                            "warn",
                            "findByKey (dedup)",
                            `Duplicate key "${existingKey}" → returned existing job #${job.id} (${job.status})`,
                          );
                          setFlash({
                            kind: "warn",
                            text: `Idempotent dedup! "${existingKey}" returned existing job #${job.id}.`,
                          });
                          await refresh();
                        });
                      }}
                    >
                      Test Dedup
                    </button>
                  )}
                </div>
              </form>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Broker Parameters</h2>
              <span className="panel-sub">resets queue</span>
            </div>
            <div className="panel-body">
              <div className="config-grid">
                <div className="config-box">
                  <label htmlFor="cfg-ttl">Lease TTL</label>
                  <input
                    id="cfg-ttl"
                    type="number"
                    min={1}
                    max={20}
                    value={config.leaseTtl}
                    onChange={(e) => void handleConfigChange("leaseTtl", Number(e.target.value))}
                  />
                </div>
                <div className="config-box">
                  <label htmlFor="cfg-backoff">Backoff</label>
                  <input
                    id="cfg-backoff"
                    type="number"
                    min={0}
                    max={20}
                    value={config.retryBackoff}
                    onChange={(e) => void handleConfigChange("retryBackoff", Number(e.target.value))}
                  />
                </div>
                <div className="config-box">
                  <label htmlFor="cfg-attempts">Max Tries</label>
                  <input
                    id="cfg-attempts"
                    type="number"
                    min={1}
                    max={10}
                    value={config.maxAttempts}
                    onChange={(e) => void handleConfigChange("maxAttempts", Number(e.target.value))}
                  />
                </div>
              </div>
              <p className="hint-text">
                Every step runs the exact async <code>JobBroker</code> and Dafny-verified{" "}
                <code>src/queue.ts</code> functions tested by Quint MBT.
              </p>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Fenced Effect Sink</h2>
              <span className="panel-sub">at-most-once ({snap.committed.length})</span>
            </div>
            <div className="panel-body">
              {snap.committed.length === 0 ? (
                <div className="empty-state">
                  No side effects committed yet. Only a worker holding the active fencing token before{" "}
                  <code>leaseUntil</code> can commit here.
                </div>
              ) : (
                <div className="effect-list">
                  {snap.committed.map((ef, idx) => {
                    const j = jobById.get(ef.jobId);
                    return (
                      <div key={`${ef.jobId}-${ef.token}-${idx}`} className="effect-row">
                        <span>
                          <strong>{j?.key ?? `job #${ef.jobId}`}</strong> by {ef.worker}
                        </span>
                        <span>
                          baton #{ef.token} · t={ef.committedAt}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Column 2: Job Docket */}
        <div>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Job Docket</h2>
                <span className="panel-sub">
                  pickNextReady → {stats.nextPickIdx >= 0 ? `"${snap.jobs[stats.nextPickIdx].key}"` : "none eligible"}
                </span>
              </div>
              <div className="filter-tabs">
                {(["all", "ready", "leased", "done", "dead", "cancelled"] as const).map((tab) => (
                  <button
                    key={tab}
                    className={`tab-btn ${statusFilter === tab ? "active" : ""}`}
                    onClick={() => setStatusFilter(tab)}
                  >
                    {tab}
                  </button>
                ))}
              </div>
            </div>

            <div className="panel-body">
              {filteredJobs.length === 0 ? (
                <div className="empty-state">
                  No jobs match this filter. Enqueue a job on the left or run a playbook above.
                </div>
              ) : (
                <div className="job-list">
                  {filteredJobs.map((job) => {
                    const globalIdx = snap.jobs.findIndex((j) => j.id === job.id);
                    const isNextPick = globalIdx === stats.nextPickIdx;
                    const isExpired = job.status === "leased" && job.leaseUntil <= snap.now;
                    const isBackoff = job.status === "ready" && job.visibleAt > snap.now;
                    const remaining = Math.max(0, job.leaseUntil - snap.now);
                    const pct = Math.min(100, Math.round((remaining / Math.max(1, config.leaseTtl)) * 100));

                    return (
                      <article
                        key={job.id}
                        className={`job-card ${isNextPick ? "next-eligible" : ""} ${isExpired ? "expired-lease" : ""}`}
                      >
                        <div className="job-top">
                          <div className="job-id-group">
                            <span className={`prio-pill ${job.priority >= 4 ? "high" : ""}`}>
                              P{job.priority}
                            </span>
                            <span className="job-key">{job.key}</span>
                            <span className="job-id-num">#{job.id}</span>
                          </div>
                          <span className={`status-pill status-${job.status}`}>{job.status}</span>
                        </div>

                        <div className="job-meta">
                          <div className="meta-items">
                            <span>
                              tries {job.attempts}/{job.maxAttempts}
                            </span>
                            {isNextPick && <span className="next-tag">NEXT PICK</span>}
                            {isBackoff && (
                              <span className="backoff-tag">
                                backoff until t={job.visibleAt} ({job.visibleAt - snap.now}s)
                              </span>
                            )}
                            {job.status === "leased" && (
                              <>
                                <span>owner {job.worker}</span>
                                <span className="token-badge">baton #{job.token}</span>
                                {isExpired ? (
                                  <span className="expired-tag">EXPIRED (leaseUntil={job.leaseUntil})</span>
                                ) : (
                                  <span>
                                    lease {remaining}s left (until t={job.leaseUntil})
                                  </span>
                                )}
                              </>
                            )}
                            {job.status === "done" && (
                              <span className="token-badge">committed #{job.token}</span>
                            )}
                          </div>

                          {(job.status === "ready" || job.status === "leased") && (
                            <button
                              className="btn btn-sm"
                              onClick={() => void handleCancel(job)}
                            >
                              Cancel
                            </button>
                          )}
                        </div>

                        {job.status === "leased" && (
                          <div className="lease-bar-track" aria-label="Lease time remaining">
                            <div
                              className={`lease-bar-fill ${isExpired ? "expired" : remaining <= 1 ? "low" : ""}`}
                              style={{ width: `${isExpired ? 100 : pct}%` }}
                            />
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Column 3: Workers & Audit Log */}
        <div>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Workers &amp; Held Batons</h2>
                <span className="panel-sub">{inFlight.length} in-flight</span>
              </div>
              <button className="btn btn-sm" onClick={handleAddWorker}>
                + Worker
              </button>
            </div>

            <div className="panel-body">
              <div className="worker-list">
                {workers.map((w) => {
                  const isFrozen = Boolean(frozenWorkers[w]);
                  const held = inFlight.filter((h) => h.worker === w);
                  return (
                    <div key={w} className={`worker-card ${isFrozen ? "frozen" : ""}`}>
                      <div className="worker-head">
                        <div className="worker-name">
                          <span>{w}</span>
                          {isFrozen && <span className="frozen-banner">FROZEN / ZOMBIE</span>}
                        </div>
                        <div className="worker-actions">
                          <button
                            className="btn btn-sm btn-primary"
                            disabled={isFrozen}
                            onClick={() => void handleClaim(w)}
                          >
                            Claim Next
                          </button>
                          <button
                            className={`btn btn-sm ${isFrozen ? "btn-baton" : ""}`}
                            onClick={() => {
                              setPlayingScenario(false);
                              const nextFrozen = !isFrozen;
                              setFrozenWorkers((prev) => ({ ...prev, [w]: nextFrozen }));
                              pushLog(
                                "warn",
                                nextFrozen ? "partition" : "unfreeze",
                                nextFrozen
                                  ? `${w} paused (GC / partition) — keeps holding local batons`
                                  : `${w} resumed`,
                              );
                            }}
                          >
                            {isFrozen ? "Unfreeze" : "Freeze"}
                          </button>
                          <button
                            className="btn btn-sm"
                            title="Simulate silent crash (drops local baton memory without notifying broker)"
                            onClick={() => handleCrashWorker(w)}
                          >
                            Crash
                          </button>
                        </div>
                      </div>

                      {held.length === 0 ? (
                        <p className="hint-text">Idle — no in-flight batons.</p>
                      ) : (
                        <div className="baton-list">
                          {held.map((h) => {
                            const job = jobById.get(h.jobId);
                            const validNow = job
                              ? canAcceptToken(job, h.worker, h.token, snap.now)
                              : false;
                            return (
                              <div
                                key={handleId(h)}
                                className={`baton-item ${validNow ? "" : "stale"}`}
                              >
                                <div className="baton-row">
                                  <div className="baton-info">
                                    <span>{job?.key ?? `job #${h.jobId}`}</span>
                                    <span className="token-badge">#{h.token}</span>
                                  </div>
                                  <span className={`baton-validity ${validNow ? "valid" : "stale"}`}>
                                    {validNow ? "VALID BATON" : "STALE / FENCED"}
                                  </span>
                                </div>
                                <div className="baton-btns">
                                  <button
                                    className="btn btn-sm"
                                    onClick={() => void handleHeartbeat(h)}
                                  >
                                    Heartbeat
                                  </button>
                                  <button
                                    className={`btn btn-sm ${validNow ? "btn-ok" : "btn-reject"}`}
                                    onClick={() => void handleComplete(h)}
                                  >
                                    {validNow ? "Complete" : "Try Zombie Complete"}
                                  </button>
                                  <button
                                    className="btn btn-sm"
                                    onClick={() => void handleFail(h)}
                                  >
                                    Fail
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Protocol Audit Trail</h2>
              <span className="panel-sub">{logs.length} events</span>
            </div>
            <div className="panel-body">
              {logs.length === 0 ? (
                <div className="empty-state">Protocol events will appear here.</div>
              ) : (
                <div className="log-list">
                  {logs.map((entry) => (
                    <div key={entry.id} className={`log-row ${entry.kind}`}>
                      <div className="log-head">
                        <span className="log-fn">{entry.fn}</span>
                        <span>t={entry.time}</span>
                      </div>
                      <div>{entry.message}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
