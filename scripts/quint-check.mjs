import { execFileSync } from "node:child_process";

execFileSync(process.execPath, ["scripts/verify.mjs", "quint"], { stdio: "inherit" });
execFileSync("quint", ["typecheck", "specs/leaseq.qnt"], { stdio: "inherit" });
execFileSync(
  "quint",
  [
    "test",
    "specs/leaseq.qnt",
    "--main=leaseq",
    "--backend=typescript",
    "--max-samples=20",
  ],
  { stdio: "inherit" },
);
execFileSync(
  "quint",
  [
    "run",
    "specs/leaseq.qnt",
    "--main=leaseq",
    "--backend=typescript",
    "--invariant=SafetyInv",
    "--witnesses",
    "zombieCompleteRejectedWitness",
    "deadLetterWitness",
    "cancelRaceWitness",
    "heartbeatExtensionWitness",
    "--max-samples=1000",
    "--max-steps=30",
    "--seed=0x42",
    "--verbosity=1",
  ],
  { stdio: "inherit" },
);
