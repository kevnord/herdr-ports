// Cross-platform (Linux + macOS) listening TCP port probe and parser.
// Runs in a single `sh -c` invocation via Herdr's `exec(..., { on })`, so it
// works identically for local macOS/Linux spaces and remote SSH machines.

export const PROBE_SCRIPT = `
cwd="$1"
os=$(uname -s 2>/dev/null || echo unknown)
host=$(hostname -s 2>/dev/null || hostname 2>/dev/null || echo "")

canon() {
  if [ -n "$1" ] && [ -d "$1" ]; then
    (cd "$1" 2>/dev/null && pwd -P) || printf '%s' "$1"
  else
    printf '%s' "$1"
  fi
}

ccwd=""
[ -n "$cwd" ] && ccwd=$(canon "$cwd")

lan=""
if [ "$os" = "Linux" ]; then
  lan=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<NF;i++) if($i=="src"){print $(i+1); exit}}')
  if [ -z "$lan" ]; then
    lan=$(hostname -I 2>/dev/null | awk '{print $1}')
  fi
elif [ "$os" = "Darwin" ]; then
  lan=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)
fi

top=""
if [ -n "$ccwd" ] && [ -d "$ccwd" ] && command -v git >/dev/null 2>&1; then
  raw_top=$(git -C "$ccwd" --no-optional-locks rev-parse --show-toplevel 2>/dev/null || true)
  [ -n "$raw_top" ] && top=$(canon "$raw_top")
fi

printf 'META\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$os" "$host" "$lan" "$top" "$ccwd"

if [ -n "$top" ]; then
  git -C "$top" --no-optional-locks worktree list --porcelain 2>/dev/null | awk '
    /^worktree / { if (wt != "") print wt "\\t" br; wt = substr($0, 10); br = ""; next }
    /^branch / { br = substr($0, 8); sub(/^refs\\/heads\\//, "", br); next }
    /^detached/ { if (br == "") br = "detached"; next }
    /^bare/ { if (br == "") br = "bare"; next }
    END { if (wt != "") print wt "\\t" br }
  ' | while IFS="$(printf '\\t')" read -r wt br; do
    cwt=$(canon "$wt")
    printf 'WT\\t%s\\t%s\\n' "$cwt" "$br"
  done
fi

emit_lsof() {
  raw=$(lsof -nP -iTCP -sTCP:LISTEN -F pcn 2>/dev/null || true)
  [ -z "$raw" ] && return 0
  socks=$(printf '%s\\n' "$raw" | awk '
    /^p/ { pid = substr($0, 2); comm = ""; next }
    /^c/ { comm = substr($0, 2); gsub(/[\\t\\r\\n]/, " ", comm); next }
    /^n/ {
      addr = substr($0, 2)
      sub(/->.*$/, "", addr)
      if (match(addr, /:[0-9]+$/)) {
        bind = substr(addr, 1, RSTART - 1)
        port = substr(addr, RSTART + 1)
        if (pid != "" && port != "") printf "SOCK\\t%s\\t%s\\t%s\\t%s\\n", pid, bind, port, comm
      }
    }
  ')
  [ -z "$socks" ] && return 0
  printf '%s\\n' "$socks"
  pids=$(printf '%s\\n' "$socks" | awk -F'\\t' '!seen[$2]++ { if (s != "") s = s ","; s = s $2 } END { print s }')
  [ -z "$pids" ] && return 0

  cwds=$(lsof -a -p "$pids" -d cwd -Fn 2>/dev/null | awk '
    /^p/ { pid = substr($0, 2); next }
    /^n/ { p = substr($0, 2); gsub(/[\\t\\r\\n]/, " ", p); if (pid != "") printf "%s\\t%s\\n", pid, p }
  ')
  ps -o pid=,ppid=,etime=,command= -p "$pids" 2>/dev/null | awk '
    NR == FNR {
      split($0, a, "\\t")
      cwd[a[1]] = a[2]
      next
    }
    {
      line = $0
      sub(/^[ ]+/, "", line)
      if (match(line, /^([0-9]+)[ ]+([0-9]+)[ ]+([^ ]+)[ ]+(.*)$/)) {
        pid = $1; ppid = $2; etime = $3
        cmd = line
        sub(/^[0-9]+[ ]+[0-9]+[ ]+[^ ]+[ ]+/, "", cmd)
        gsub(/[\\t\\r\\n]/, " ", cmd)
        printf "PROC\\t%s\\t%s\\t%s\\t\\t%s\\t%s\\n", pid, ppid, cwd[pid], etime, cmd
      }
    }
  ' - <<EOF_CWDS
$cwds
EOF_CWDS
}

if [ "$os" = "Linux" ] && command -v ss >/dev/null 2>&1; then
  socks=$(ss -H -tlnp 2>/dev/null | awk '
    {
      addr = $4
      if (!match(addr, /:[0-9]+$/)) next
      bind = substr(addr, 1, RSTART - 1)
      port = substr(addr, RSTART + 1)
      rest = $0
      found = 0
      while (match(rest, /\\("([^"]*)",pid=([0-9]+)/)) {
        chunk = substr(rest, RSTART, RLENGTH)
        rest = substr(rest, RSTART + RLENGTH)
        comm = chunk
        sub(/^\\("/, "", comm)
        sub(/",pid=[0-9]+$/, "", comm)
        pid = chunk
        sub(/^\\(".*",pid=/, "", pid)
        gsub(/[\\t\\r\\n]/, " ", comm)
        printf "SOCK\\t%s\\t%s\\t%s\\t%s\\n", pid, bind, port, comm
        found = 1
      }
    }
  ')
  if [ -n "$socks" ]; then
    printf '%s\\n' "$socks"
    pids=$(printf '%s\\n' "$socks" | awk -F'\\t' '!seen[$2]++ { print $2 }')
    pid_csv=$(printf '%s\\n' "$pids" | paste -sd, -)
    ps_info=$(ps -o pid=,ppid=,etime= -p "$pid_csv" 2>/dev/null || true)
    for pid in $pids; do
      [ -r "/proc/$pid/stat" ] || continue
      pcwd=$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)
      pcwd=$(printf '%s' "$pcwd" | tr '\\t\\n\\r' '   ')
      cmd=$(tr '\\0\\t\\n\\r' '    ' < "/proc/$pid/cmdline" 2>/dev/null | sed 's/  *$//' || true)
      unit=$(awk -F/ '
        {
          u = $NF
          if (u ~ /\\.service$/ && u !~ /^hc-hold-/ && u !~ /^user@[0-9]+\\.service$/) {
            sub(/\\.service$/, "", u)
            print u
            exit
          }
        }
      ' "/proc/$pid/cgroup" 2>/dev/null || true)
      pe=$(printf '%s\\n' "$ps_info" | awk -v p="$pid" '$1 == p { print $2 "\\t" $3; exit }')
      ppid=$(printf '%s' "$pe" | awk -F'\\t' '{ print $1 }')
      etime=$(printf '%s' "$pe" | awk -F'\\t' '{ print $2 }')
      printf 'PROC\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$pid" "$ppid" "$pcwd" "$unit" "$etime" "$cmd"
    done
  fi
elif command -v lsof >/dev/null 2>&1; then
  emit_lsof
fi
`;

// Known coding-agent, editor, multiplexer, and LSP loopback IPC tools that run
// with cwd inside the repo but aren't app/dev servers.
const INTERNAL_COMM = new Set([
  "agy",
  "claude",
  "codex",
  "opencode",
  "copilot",
  "cursor-agent",
  "cursor",
  "herdr",
  "herdr-core",
  "hc",
  "orcad",
  "nvim",
  "vim",
  "zed",
  "code",
  "code-server",
  "gopls",
  "rust-analyzer",
  "clangd",
  "pylsp",
  "pyright",
  "pyright-langserver",
  "tsserver",
  "typescript-language-server",
  "eslint_d",
  "prettierd",
  "biome",
  "marksman",
  "lua-language-server",
  "tailwindcss-language-server",
]);

function normalizeBind(raw) {
  let b = (raw || "").trim();
  if (b.startsWith("[") && b.endsWith("]")) b = b.slice(1, -1);
  const pct = b.indexOf("%");
  if (pct !== -1) b = b.slice(0, pct);
  if (b.startsWith("::ffff:")) b = b.slice(7);
  if (b === "*") return "0.0.0.0";
  return b || "0.0.0.0";
}

function classifyScope(bind) {
  if (bind === "0.0.0.0" || bind === "::") return "all";
  if (bind === "127.0.0.1" || bind === "::1" || bind === "localhost" || bind.startsWith("127.")) return "loopback";
  return "lan";
}

function bindRank(entry) {
  const scopeRank = entry.scope === "all" ? 3 : entry.scope === "lan" ? 2 : 1;
  const ipv4Rank = entry.bind.includes(":") ? 0 : 1;
  return scopeRank * 10 + ipv4Rank;
}

function trimSlash(p) {
  if (!p) return "";
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
}

function pathMatches(root, cwd, cmdline) {
  const r = trimSlash(root);
  if (!r || r === "/") return false;
  const c = trimSlash(cwd);
  if (c === r || c.startsWith(r + "/")) return true;
  if (!cmdline) return false;
  let idx = cmdline.indexOf(r);
  while (idx !== -1) {
    const before = idx === 0 ? " " : cmdline[idx - 1];
    const after = idx + r.length < cmdline.length ? cmdline[idx + r.length] : " ";
    const beforeOk = /[\s="'(:]/.test(before);
    const afterOk = after === "/" || /[\s="'):,]/.test(after);
    if (beforeOk && afterOk) return true;
    idx = cmdline.indexOf(r, idx + 1);
  }
  return false;
}

function relativeTo(root, cwd) {
  const r = trimSlash(root);
  const c = trimSlash(cwd);
  if (!r || !c) return "";
  if (c === r) return "";
  if (c.startsWith(r + "/")) return c.slice(r.length + 1);
  return "";
}

function basename(p) {
  const s = trimSlash(p);
  const i = s.lastIndexOf("/");
  return i >= 0 ? s.slice(i + 1) : s;
}

function isInternal(comm, cmdline, scope) {
  if (scope !== "loopback") return false;
  const c = (comm || "").toLowerCase();
  if (INTERNAL_COMM.has(c)) return true;
  const low = (cmdline || "").toLowerCase();
  if (low.includes("orcad.js") || low.includes("language-server") || low.includes("lsp-server") || low.includes("mcp-server")) return true;
  if (c === "mainthread" && (low.includes("orcad") || low.includes(".antigravity") || low.includes(".vscode"))) return true;
  return false;
}

function inferService(comm, cmdline, unit) {
  const cmd = cmdline || "";
  const low = cmd.toLowerCase();
  const c = (comm || "").trim();

  if (c.startsWith("next-server") || /\bnext(\.js)?\b/.test(low)) return "Next.js";
  if (/\bvite\b/.test(low)) return "Vite";
  if (/\bastro\b/.test(low)) return "Astro";
  if (/\bnuxt\b/.test(low)) return "Nuxt";
  if (/\bstorybook\b/.test(low)) return "Storybook";
  if (/\bwebpack\b/.test(low)) return "Webpack";
  if (/\bparcel\b/.test(low)) return "Parcel";
  if (/\bvitest\b/.test(low)) return "Vitest";
  if (/\bplaywright\b/.test(low)) return "Playwright";
  if (/\besbuild\b/.test(low)) return "esbuild";
  if (/http\.server|simplehttprequesthandler|threadinghttpserver/.test(low)) return "Python HTTP";
  if (/\buvicorn\b/.test(low)) return "Uvicorn";
  if (/\bgunicorn\b/.test(low)) return "Gunicorn";
  if (/\bmanage\.py\s+runserver\b/.test(low)) return "Django";
  if (/\bflask\b/.test(low)) return "Flask";
  if (/\bpuma\b|\brails\s+s/.test(low)) return "Rails";
  if (/\brootlesskit\b|\bdocker-proxy\b/.test(low)) return "Docker";
  if (/\bpostgres\b/.test(low)) return "Postgres";
  if (/\bredis-server\b/.test(low)) return "Redis";
  if (/\bcaddy\b/.test(low)) return "Caddy";
  if (/\bnginx\b/.test(low)) return "nginx";
  if (/\bcloudflared\b/.test(low)) return "cloudflared";
  if (/\bttyd\b/.test(low)) return "ttyd";

  // Try to pick out a meaningful script file for node/bun/deno/python/ruby.
  if (/^(node|bun|deno|python3?|ruby|tsx|ts-node|mainthread)$/i.test(c)) {
    const tokens = cmd.split(/\s+/).filter(Boolean);
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.startsWith("-")) continue;
      if (/\.(m?js|cjs|tsx?|py|rb)$/.test(tok)) {
        const clean = tok.replace(/^.*\/node_modules\/\.bin\//, "");
        const parts = clean.split("/").filter(Boolean);
        return parts.length >= 2 ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : parts[0] || c;
      }
    }
  }

  if (unit) return unit;
  return c || "process";
}

function compactCommand(cmdline, root, comm) {
  if (!cmdline) return comm || "";
  let s = cmdline.trim().replace(/\s+/g, " ");
  if (root) {
    const r = trimSlash(root);
    if (r && r.length > 1) s = s.split(r + "/").join("./");
  }
  s = s.replace(/^\/[^\s]*\/(node|bun|deno|python3?|ruby|sh|bash)\b/, "$1");
  if (s.length > 110) s = s.slice(0, 107) + "…";
  return s;
}

export function formatEtime(etime) {
  const s = (etime || "").trim();
  if (!s) return "";
  // ps etime formats: [[DD-]HH:]MM:SS
  const dayMatch = /^(\d+)-(\d+):(\d+):(\d+)$/.exec(s);
  if (dayMatch) {
    const d = Number(dayMatch[1]), h = Number(dayMatch[2]);
    return h ? `${d}d ${h}h` : `${d}d`;
  }
  const parts = s.split(":").map(Number);
  if (parts.some(Number.isNaN)) return s;
  if (parts.length === 3) {
    const [h, m] = parts;
    return h ? `${h}h ${m}m` : `${m}m`;
  }
  if (parts.length === 2) {
    const [m, sec] = parts;
    return m ? `${m}m` : `${sec}s`;
  }
  return s;
}

export function parseProbe(stdout, { on = null, fallbackCwd = "" } = {}) {
  const meta = { os: "", host: "", lanIp: "", toplevel: "", cwd: trimSlash(fallbackCwd) };
  const worktrees = [];
  const rawSocks = [];
  const procs = new Map();

  for (const line of (stdout || "").split("\n")) {
    if (!line) continue;
    const f = line.split("\t");
    const kind = f[0];
    if (kind === "META") {
      meta.os = f[1] || "";
      meta.host = f[2] || "";
      meta.lanIp = f[3] || "";
      meta.toplevel = trimSlash(f[4] || "");
      meta.cwd = trimSlash(f[5] || fallbackCwd || "");
    } else if (kind === "WT") {
      const path = trimSlash(f[1] || "");
      if (path) worktrees.push({ path, branch: f[2] || "", name: basename(path) });
    } else if (kind === "SOCK") {
      const pid = Number(f[1]);
      const bind = normalizeBind(f[2]);
      const port = Number(f[3]);
      const comm = (f[4] || "").trim();
      if (Number.isFinite(pid) && pid > 0 && Number.isFinite(port) && port > 0) {
        rawSocks.push({ pid, bind, port, comm, scope: classifyScope(bind) });
      }
    } else if (kind === "PROC") {
      const pid = Number(f[1]);
      if (Number.isFinite(pid) && pid > 0) {
        procs.set(pid, {
          pid,
          ppid: Number(f[2]) || 0,
          cwd: trimSlash(f[3] || ""),
          unit: (f[4] || "").trim(),
          etime: (f[5] || "").trim(),
          cmdline: f.slice(6).join("\t").trim(),
        });
      }
    }
  }

  const primaryRoot = meta.toplevel || meta.cwd;
  const siblingWorktrees = worktrees
    .filter(w => w.path && w.path !== primaryRoot)
    .sort((a, b) => b.path.length - a.path.length);
  const currentWorktree = worktrees.find(w => w.path === primaryRoot) ?? null;

  // Deduplicate dual-stack / duplicate bindings per (pid, port).
  const byPidPort = new Map();
  for (const s of rawSocks) {
    const k = `${s.pid}:${s.port}`;
    const prev = byPidPort.get(k);
    if (!prev || bindRank(s) > bindRank(prev)) byPidPort.set(k, s);
  }

  const remoteHost = meta.lanIp || meta.host || on || "localhost";
  const sshTarget = meta.host || meta.lanIp || on || "";

  const entries = [];
  for (const sock of byPidPort.values()) {
    const proc = procs.get(sock.pid) ?? { pid: sock.pid, ppid: 0, cwd: "", unit: "", etime: "", cmdline: "" };
    const comm = sock.comm || proc.cmdline.split(/\s+/)[0] || "process";

    let match = "other";
    let matchedRoot = "";
    let worktreeName = "";
    let worktreeBranch = "";

    if (primaryRoot && pathMatches(primaryRoot, proc.cwd, proc.cmdline)) {
      match = "current";
      matchedRoot = primaryRoot;
      worktreeName = currentWorktree?.name || basename(primaryRoot);
      worktreeBranch = currentWorktree?.branch || "";
    } else {
      for (const wt of siblingWorktrees) {
        if (pathMatches(wt.path, proc.cwd, proc.cmdline)) {
          match = "worktree";
          matchedRoot = wt.path;
          worktreeName = wt.name;
          worktreeBranch = wt.branch;
          break;
        }
      }
    }

    const relCwd = matchedRoot ? relativeTo(matchedRoot, proc.cwd) : "";
    const internal = isInternal(comm, proc.cmdline, sock.scope);
    const service = inferService(comm, proc.cmdline, proc.unit);
    const command = compactCommand(proc.cmdline, matchedRoot, comm);

    let url = `http://localhost:${sock.port}`;
    let reachable = true;
    let sshForward = null;

    if (on) {
      if (sock.scope === "all") {
        url = `http://${remoteHost}:${sock.port}`;
        reachable = true;
      } else if (sock.scope === "lan") {
        url = `http://${sock.bind}:${sock.port}`;
        reachable = true;
      } else {
        url = `http://localhost:${sock.port}`;
        reachable = false;
        sshForward = sshTarget ? `ssh -N -L ${sock.port}:127.0.0.1:${sock.port} ${sshTarget}` : null;
      }
    } else if (sock.scope === "lan") {
      url = `http://${sock.bind}:${sock.port}`;
      reachable = true;
    }

    entries.push({
      id: `${sock.pid}-${sock.port}`,
      port: sock.port,
      bind: sock.bind,
      scope: sock.scope,
      pid: sock.pid,
      comm,
      service,
      command,
      cwd: proc.cwd,
      relCwd,
      unit: proc.unit,
      uptime: formatEtime(proc.etime),
      match,
      worktreeName,
      worktreeBranch,
      internal,
      url,
      reachable,
      sshForward,
      remote: Boolean(on),
    });
  }

  entries.sort((a, b) => a.port - b.port || a.pid - b.pid);

  const current = entries.filter(e => e.match === "current" && !e.internal);
  const worktree = entries.filter(e => e.match === "worktree" && !e.internal);
  const internalRepo = entries.filter(e => (e.match === "current" || e.match === "worktree") && e.internal);
  const other = entries.filter(e => e.match === "other" && !e.internal);

  return {
    meta: {
      ...meta,
      root: primaryRoot,
      repoName: primaryRoot ? basename(primaryRoot) : "",
      branch: currentWorktree?.branch || "",
      worktreeCount: worktrees.length,
    },
    entries,
    current,
    worktree,
    internalRepo,
    other,
    repoCount: current.length + worktree.length,
  };
}
