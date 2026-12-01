import { execFileSync } from "node:child_process";
import { resolveLsRoot, resolveLscCli, resolveLsqCli } from "./tooling.mjs";

const backend = process.argv[2] || "dafny";
if (backend === "quint") {
  execFileSync(process.execPath, [resolveLsqCli(), "check", "src/queue.ts"], {
    stdio: "inherit",
    env: { ...process.env, LEMMASCRIPT: resolveLsRoot() },
  });
} else {
  execFileSync(process.execPath, [resolveLscCli(), "check", "--backend=" + backend, "src/queue.ts"], {
    stdio: "inherit",
  });
}
