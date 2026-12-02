# Ports for Herdr

A **Ports** side panel mod and layout for the [Herdr](https://herdr.dev) desktop app. It shows listening TCP ports for the current repository — including sibling git worktrees — right alongside **Files** and **Changes** on the top right.

![Ports for Herdr: acme-web showing multiple services with LAN and loopback badges on the left, and a feat-billing worktree showing a sibling Next.js server with two-click Stop confirmation on the right](preview.png)

## Features

- **Right-panel integration:** Adds a **Ports** toggle button (with a live count pill) right beside **Files** and **Changes** in the top bar, opening in the same collapsible side panel.
- **Repo & git worktree aware:** Follows the focused pane's folder and groups listening TCP sockets into:
  - **This checkout** — matches processes whose `cwd` (including subdirectories) or command line belongs to the active checkout.
  - **Other worktrees** — matches sibling worktrees and the main checkout via `git worktree list`, tagged with their branch name.
  - **Repo / All toggle** — switch to **All** anytime to inspect every listening port on the machine.
- **Works locally and over SSH:** Runs a single POSIX `sh` probe (`ss` + `/proc` on Linux, `lsof` + `ps` on macOS) via Herdr's built-in `exec(..., { on })`. No helper binary or daemon is required on remote machines.
- **Remote LAN vs. loopback aware:**
  - Local spaces open `http://localhost:<port>` directly.
  - Remote spaces detect the host's LAN IP: `0.0.0.0` / LAN-bound services show a green `LAN` badge with one-click **Open** (`http://<lan-ip>:<port>`) and **Copy URL**, while `127.0.0.1` loopback-only services show an amber `loopback` badge with one-click **Copy SSH tunnel** (`ssh -N -L <port>:127.0.0.1:<port> <host>`).
- **Noise filtering:** Hides internal loopback IPC ports opened by coding agents, editors, and language servers (`claude`, `codex`, `agy`, `nvim`, `gopls`, `rust-analyzer`, etc.) by default, with a one-click toggle at the bottom to reveal them.
- **Quick actions:** Open in browser, Copy URL / SSH forward, and safe two-click **Stop** (stops systemd `--user` units cleanly on Linux when detected, or sends `SIGTERM` to the PID).
- **Theme-native & gentle polling:** Uses `theme()` tokens for every dark and light theme; polls every 4s while visible, backs off to 15s when the panel is hidden, and pauses when the window is inactive.

## Install

### Option 1: Ask your Herdr agent

Paste this into any agent inside Herdr:

> Read `~/.config/herdr-app/AGENTS.md`, then install the Ports mod from `https://github.com/kevnord/herdr-ports` following its `RECIPE.md`.

### Option 2: Install script (macOS / Linux)

Run on the machine where the **Herdr desktop app** runs:

```sh
git clone https://github.com/kevnord/herdr-ports
cd herdr-ports
./install.sh

herdr-app check ~/.config/herdr-app/mods/ports
herdr-app check ~/.config/herdr-app/mods/sheet-tabs-ports
herdr-app do layout.switch '{"name":"herdr-ports"}'
```

`install.sh` never overwrites existing modified files silently — any differing file is backed up beside the new one as `<file>.bak-<timestamp>`.

Press `Ctrl-Shift-L` to cycle layouts, or `Ctrl-Alt-Shift-Escape` to return to the default layout at any time.

### Option 3: Wire into your own custom layout

If you already maintain a personal layout (cloned from `main` or custom-built), copy only `mods/ports/` into `~/.config/herdr-app/mods/ports/`:

```sh
cp -R mods/ports ~/.config/herdr-app/mods/ports
herdr-app check ~/.config/herdr-app/mods/ports
```

Then add a `ports` block inside your layout's `panel-body` stack:

```json
{
  "id": "ports",
  "type": "block",
  "content": {
    "mod": "ports",
    "props": { "bare": true }
  }
}
```

And trigger it from your tab bar or shortcut with:

```js
run("layout.select", { stack: "panel-body", child: "ports" });
run("layout.show", { id: "panel" });
```

You can also open the panel standalone from the Command Palette via **Open Ports panel** (`mod.open` with `{"name": "ports"}`).

## What's included

| Path | Description |
|---|---|
| `mods/ports/` | The Ports panel mod (`main.js`, `probe.js`, `mod.json`, and SVG icons) |
| `mods/sheet-tabs-ports/` | Clone of Herdr's read-only `sheet-tabs` mod adding the **Ports** button and live count pill beside **Files** and **Changes** |
| `layouts/herdr-ports.json` | Clone of Herdr's `main` layout (`Herdr + Ports`) wired to `sheet-tabs-ports` and adding `ports` to `panel-body` |
| `install.sh` | Non-destructive installer for `~/.config/herdr-app` (respects `$HERDR_APP_HOME`) |
| `RECIPE.md` | Concise installation instructions for AI agents |
| `tests/probe.test.mjs` | Unit and live smoke tests for the Linux/macOS port probe (`node tests/probe.test.mjs`) |

## Platform notes

- **Linux (local & remote):** Uses `ss -H -tlnp` + `/proc/<pid>` (falls back to `lsof` if `ss` is absent). Detects systemd `--user` service units via `/proc/<pid>/cgroup`.
- **macOS (local & remote):** Uses `lsof -nP -iTCP -sTCP:LISTEN` + `ps`.
- **Why a separate layout?** Herdr's shipped `main` layout and `sheet-tabs` mod are read-only and restored on app start. Shipping `herdr-ports.json` + `sheet-tabs-ports` keeps Herdr's defaults untouched while preserving all of `main`'s look and Settings › Look options.

## Development & testing

```sh
node tests/probe.test.mjs
herdr-app check ~/.config/herdr-app/mods/ports
herdr-app check ~/.config/herdr-app/mods/sheet-tabs-ports
```

## License

Apache-2.0 — see [LICENSE](LICENSE). `mods/sheet-tabs-ports/` and `layouts/herdr-ports.json` are adapted from Herdr's default `sheet-tabs` mod and `main` layout ([herdrdev/herdr-app](https://github.com/herdrdev/herdr-app), Apache-2.0).
