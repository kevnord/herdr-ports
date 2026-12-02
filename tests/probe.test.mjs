// Unit and smoke tests for mods/ports/probe.js.
// Runs with Node 18+ (no external dependencies): `node tests/probe.test.mjs`
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { PROBE_SCRIPT, parseProbe, formatEtime } from "../mods/ports/probe.js";

// 1. Live smoke test on the current machine (Linux or macOS)
if (process.platform === "linux" || process.platform === "darwin") {
  const stdout = execFileSync("sh", ["-c", PROBE_SCRIPT, "ports", process.cwd()], { encoding: "utf8" });
  const live = parseProbe(stdout, { on: null, fallbackCwd: process.cwd() });
  assert.ok(live.meta.os === "Linux" || live.meta.os === "Darwin", "should detect OS");
  assert.ok(Array.isArray(live.entries), "entries should be an array");
}

// 2. Synthetic Linux remote probe (worktrees, subdirs, systemd units, LAN vs loopback, internal filter)
const linuxStdout = [
  "META\tLinux\tdevbox\t192.168.1.42\t/home/dev/.herdr/worktrees/acme-web/feat-billing\t/home/dev/.herdr/worktrees/acme-web/feat-billing",
  "WT\t/home/dev/Projects/acme-web\tmain",
  "WT\t/home/dev/.herdr/worktrees/acme-web/feat-billing\tfeat-billing",
  "SOCK\t1001\t0.0.0.0\t5173\tnode",
  "SOCK\t1001\t[::]\t5173\tnode",
  "SOCK\t1002\t127.0.0.1\t5174\tnode",
  "SOCK\t1003\t0.0.0.0\t3000\tnext-server",
  "SOCK\t1004\t127.0.0.1\t41234\tclaude",
  "SOCK\t1005\t127.0.0.1\t45120\tagy",
  "SOCK\t1006\t0.0.0.0\t8080\tpython3",
  "PROC\t1001\t1\t/home/dev/.herdr/worktrees/acme-web/feat-billing/web\tacme-web\t02:15\tnode /home/dev/.herdr/worktrees/acme-web/feat-billing/web/node_modules/.bin/vite --host 0.0.0.0 --port 5173",
  "PROC\t1002\t1\t/home/dev/.herdr/worktrees/acme-web/feat-billing/docs\t\t00:45\tnode /home/dev/.herdr/worktrees/acme-web/feat-billing/docs/node_modules/.bin/astro dev --port 5174",
  "PROC\t1003\t1\t/home/dev/Projects/acme-web\t\t1-03:20:00\tnext-server (v15.2.0)",
  "PROC\t1004\t1\t/home/dev/.herdr/worktrees/acme-web/feat-billing\t\t10:00\tclaude",
  "PROC\t1005\t1\t/home/dev/Projects/acme-web\t\t05:00\tagy",
  "PROC\t1006\t1\t/home/dev/Projects/other-app\t\t03:15:00\tpython3 -m http.server 8080",
].join("\n");

const remote = parseProbe(linuxStdout, {
  on: "devbox",
  fallbackCwd: "/home/dev/.herdr/worktrees/acme-web/feat-billing",
});

assert.equal(remote.meta.repoName, "feat-billing");
assert.equal(remote.meta.branch, "feat-billing");
assert.equal(remote.current.length, 2, "dual-stack 5173 dedupes; 5173 + 5174 match current worktree");
assert.equal(remote.current[0].port, 5173);
assert.equal(remote.current[0].service, "Vite");
assert.equal(remote.current[0].relCwd, "web");
assert.equal(remote.current[0].unit, "acme-web");
assert.equal(remote.current[0].reachable, true);
assert.equal(remote.current[0].url, "http://192.168.1.42:5173");

assert.equal(remote.current[1].port, 5174);
assert.equal(remote.current[1].service, "Astro");
assert.equal(remote.current[1].reachable, false);
assert.equal(remote.current[1].sshForward, "ssh -N -L 5174:127.0.0.1:5174 devbox");

assert.equal(remote.worktree.length, 1, "main checkout port matches as sibling worktree");
assert.equal(remote.worktree[0].port, 3000);
assert.equal(remote.worktree[0].service, "Next.js");
assert.equal(remote.worktree[0].worktreeBranch, "main");
assert.equal(remote.worktree[0].uptime, "1d 3h");

assert.equal(remote.internalRepo.length, 2, "claude + agy loopback ports are classified internal");
assert.equal(remote.other.length, 1);
assert.equal(remote.other[0].port, 8080);
assert.equal(remote.repoCount, 3);

// 3. Synthetic macOS local probe (lsof format, cmdline-only match when cwd is $HOME)
const macStdout = [
  "META\tDarwin\tmacbook\t192.168.1.99\t/Users/alex/Projects/api\t/Users/alex/Projects/api",
  "WT\t/Users/alex/Projects/api\tmain",
  "SOCK\t200\t127.0.0.1\t4000\tnode",
  "SOCK\t200\t[::1]\t4000\tnode",
  "PROC\t200\t1\t/Users/alex\t\t00:42\tnode /Users/alex/Projects/api/server/index.ts",
].join("\n");

const local = parseProbe(macStdout, { on: null, fallbackCwd: "/Users/alex/Projects/api" });
assert.equal(local.current.length, 1, "cmdline path matches even when cwd is $HOME");
assert.equal(local.current[0].port, 4000);
assert.equal(local.current[0].service, "server/index.ts");
assert.equal(local.current[0].url, "http://localhost:4000");
assert.equal(local.current[0].reachable, true);
assert.equal(formatEtime("00:42"), "42s");
assert.equal(formatEtime("03:15:00"), "3h 15m");

console.log("All probe tests passed!");
