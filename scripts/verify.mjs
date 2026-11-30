import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const lsRoot = resolve(process.env.LEMMASCRIPT_ROOT || process.env.LEMMASCRIPT || "../LemmaScript");
const lscCli = resolve(lsRoot, "tools/dist/lsc.js");
if (!existsSync(lscCli)) {
  throw new Error("Build LemmaScript first (or set LEMMASCRIPT_ROOT).");
}

const backend = process.argv[2] || "dafny";
if (backend === "quint") {
  const lsqRoot = resolve(process.env.LEMMASCRIPT_QUINT_ROOT || "../lemmascript-quint");
  const lsqCli = resolve(lsqRoot, "dist/cli.js");
  if (!existsSync(lsqCli)) {
    throw new Error("Build lemmascript-quint first (or set LEMMASCRIPT_QUINT_ROOT).");
  }
  execFileSync(process.execPath, [lsqCli, "check", "src/queue.ts"], {
    stdio: "inherit",
    env: { ...process.env, LEMMASCRIPT: lsRoot },
  });
} else {
  execFileSync(process.execPath, [lscCli, "check", "--backend=" + backend, "src/queue.ts"], { stdio: "inherit" });
}
