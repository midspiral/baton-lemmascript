import { execFileSync } from "node:child_process";
import { resolveLsRoot, resolveLsqCli } from "./tooling.mjs";

const fns = process.argv[2] || "pickNextReady,findByKey,canAcceptToken,expireOrFailJob";
execFileSync(
  process.execPath,
  [
    resolveLsqCli(),
    "mutate",
    "src/queue.ts",
    "--spec=specs/baton.qnt",
    "--main=baton",
    "--invariant=SafetyInv",
    `--fn=${fns}`,
    "--max-samples=150",
    "--max-steps=25",
    "--seed=0x42",
  ],
  { stdio: "inherit", env: { ...process.env, LEMMASCRIPT: resolveLsRoot() } },
);
