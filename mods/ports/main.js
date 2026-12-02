// Shows local TCP ports listening in the current repo (and its worktrees),
// with quick Open, Copy URL / SSH forward, and safe two-click Stop actions.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  spaces,
  panes,
  focused,
  exec,
  theme,
  settings,
  window,
  layout,
  props,
  shared,
  setShared,
  checking,
  notify,
} from "herdr";
import { PROBE_SCRIPT, parseProbe } from "./probe.js";

const POLL_ACTIVE_MS = 4000;
const POLL_HIDDEN_MS = 15000;
const ICON = (name) => `mods/ports/${name}.svg`;

function panelHidden() {
  const root = layout();
  if (!root || props()?.bare !== true) return false;
  const stack = [root];
  let panel = null, body = null;
  while (stack.length) {
    const n = stack.pop();
    if (n?.id === "panel") panel = n;
    if (n?.id === "panel-body") body = n;
    if (Array.isArray(n?.children)) stack.push(...n.children);
  }
  if (!panel || !body) return false;
  return Boolean(panel.hidden) || body.active !== "ports";
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null
    ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null)
    : space?.machine ?? null;
  return {
    cwd: pane?.cwd || f?.cwd || space?.folder || "",
    on,
    space: space?.id ?? null,
    spaceName: space?.name ?? "",
  };
}

const locKey = () => {
  const l = location();
  return JSON.stringify([l.on, l.cwd, l.space]);
};

function tint(color, alpha) {
  return /^#[0-9a-f]{6}$/i.test(color ?? "") ? color + alpha : color;
}

function stopProp(_e, cx) {
  cx.stop_propagation();
}

export default class Ports extends View {
  init(_props, cx) {
    this.scope = "repo"; // "repo" | "all"
    this.showInternal = false;
    this.context = null;
    this.data = null;
    this.loading = false;
    this.error = null;
    this.copiedId = null;
    this.confirmStopId = null;
    this.stoppingId = null;
    this.lastPoll = 0;

    if (checking()) return;
    this.refresh(cx, true);
    cx.timer.every(1000, cx => this.tick(cx));
  }

  current(context) {
    return this.context === context && locKey() === context.key;
  }

  publishCount(spaceId, count) {
    if (checking() || !spaceId) return;
    const prev = shared("ports.counts");
    const map = prev && typeof prev === "object" && !Array.isArray(prev) ? prev : {};
    if (map[spaceId] === count) return;
    setShared("ports.counts", { ...map, [spaceId]: count });
  }

  tick(cx) {
    if (checking()) return;
    const w = window();
    const winVisible = w?.visible !== false && w?.active !== false;
    const hidden = panelHidden();
    const shown = winVisible && !hidden;
    const becameShown = shown && this.wasShown === false;
    this.wasShown = shown;
    if (!winVisible || this.loading) return;
    const now = Date.now();
    const interval = hidden ? POLL_HIDDEN_MS : POLL_ACTIVE_MS;
    if (becameShown || now - this.lastPoll >= interval) this.refresh(cx, false);
  }

  refresh(cx, force = false) {
    if (checking()) return;
    const loc = location();
    const nextKey = JSON.stringify([loc.on, loc.cwd, loc.space]);
    const visiting = nextKey !== this.context?.key;
    if (visiting) {
      this.context = { key: nextKey, ...loc };
      this.data = null;
      this.error = null;
      this.confirmStopId = null;
      this.stoppingId = null;
      this.loading = false;
    } else if (this.loading && !force) {
      return;
    }

    const context = this.context;
    this.loading = true;
    this.lastPoll = Date.now();
    if (visiting || force) cx.notify();

    cx.spawn(async cx => {
      try {
        const res = await exec("sh", ["-c", PROBE_SCRIPT, "ports", context.cwd || ""], {
          on: context.on,
          timeout: 10000,
        });
        if (!this.current(context)) return;
        if (res.code !== 0 && !res.stdout.trim()) {
          throw new Error(res.stderr.trim() || `Port probe exited ${res.code}`);
        }
        this.data = parseProbe(res.stdout, {
          on: context.on,
          fallbackCwd: context.cwd,
        });
        this.error = null;
        this.publishCount(context.space, this.data.repoCount);
      } catch (e) {
        if (!this.current(context)) return;
        this.error = String(e?.message || e);
      } finally {
        if (this.current(context)) {
          this.loading = false;
          this.lastPoll = Date.now();
          cx.notify();
        }
      }
    });
  }

  copyText(id, text, cx) {
    if (!text) return;
    cx.write_to_clipboard(text);
    this.copiedId = id;
    cx.notify();
    cx.timer.after(1500, cx => {
      if (this.copiedId === id) {
        this.copiedId = null;
        cx.notify();
      }
    });
  }

  armStop(entry, cx) {
    const id = entry.id;
    if (this.confirmStopId === id) {
      this.confirmStopId = null;
      this.stopEntry(entry, cx);
      return;
    }
    this.confirmStopId = id;
    cx.notify();
    cx.timer.after(3500, cx => {
      if (this.confirmStopId === id) {
        this.confirmStopId = null;
        cx.notify();
      }
    });
  }

  stopEntry(entry, cx) {
    if (checking()) return;
    const context = this.context;
    if (!context) return;
    this.stoppingId = entry.id;
    cx.notify();

    cx.spawn(async cx => {
      try {
        let res;
        if (entry.unit) {
          res = await exec("systemctl", ["--user", "stop", `${entry.unit}.service`], {
            on: context.on,
            timeout: 10000,
          });
          if (res.code !== 0) {
            res = await exec("kill", ["-TERM", String(entry.pid)], { on: context.on, timeout: 5000 });
          }
        } else {
          res = await exec("kill", ["-TERM", String(entry.pid)], { on: context.on, timeout: 5000 });
        }
        if (res.code !== 0) {
          notify({
            title: `Could not stop :${entry.port}`,
            body: res.stderr.trim() || `Exit code ${res.code}`,
            level: "error",
            timeout: 4000,
          });
        }
      } catch (e) {
        notify({
          title: `Could not stop :${entry.port}`,
          body: String(e?.message || e),
          level: "error",
          timeout: 4000,
        });
      } finally {
        if (this.current(context)) {
          this.stoppingId = null;
          cx.notify();
          cx.timer.after(450, cx => this.refresh(cx, true));
        }
      }
    });
  }

  badge(text, fg, bg) {
    return div()
      .flex_none()
      .px(6)
      .py(1)
      .rounded(4)
      .bg(bg)
      .text_size(10.5)
      .font_medium()
      .text_color(fg)
      .child(text);
  }

  iconButton(id, iconName, tooltip, onClick, t, accent = null) {
    return div()
      .id(id)
      .size(24)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(6)
      .cursor_pointer()
      .text_color(accent ?? t.muted)
      .hover(s => s.bg(t.raised).text_color(accent ?? t.foreground))
      .accessibility_label(tooltip)
      .tooltip(tooltip)
      .on_mouse_down("left", stopProp)
      .on_click(onClick)
      .child(svg(ICON(iconName)).size(13));
  }

  renderRow(entry, t, mono, cx) {
    const copied = this.copiedId === entry.id;
    const confirming = this.confirmStopId === entry.id;
    const stopping = this.stoppingId === entry.id;

    const dotColor = entry.internal
      ? t.dim
      : entry.reachable
        ? t.done
        : t.blocked;

    const bindLabel = entry.remote
      ? (entry.scope === "loopback" ? "loopback" : "LAN")
      : (entry.scope === "all" ? "0.0.0.0" : entry.scope === "loopback" ? "localhost" : entry.bind);

    const bindColor = entry.remote
      ? (entry.scope === "loopback" ? t.blocked : t.done)
      : t.muted;

    const copyValue = entry.reachable ? entry.url : (entry.sshForward || entry.url);
    const copyTip = entry.reachable
      ? `Copy ${entry.url}`
      : (entry.sshForward ? `Copy SSH tunnel: ${entry.sshForward}` : `Copy ${entry.url}`);

    const stopTip = entry.unit
      ? `Stop systemd unit ${entry.unit}.service`
      : `Stop PID ${entry.pid} (SIGTERM)`;

    const metaParts = [];
    if (entry.match === "worktree" && (entry.worktreeBranch || entry.worktreeName)) {
      metaParts.push(entry.worktreeBranch ? `${entry.worktreeName} · ${entry.worktreeBranch}` : entry.worktreeName);
    } else if (entry.match === "other" && entry.cwd) {
      const folder = entry.cwd.split("/").filter(Boolean).slice(-2).join("/");
      if (folder) metaParts.push(folder);
    }
    metaParts.push(`PID ${entry.pid}`);
    if (entry.uptime) metaParts.push(entry.uptime);

    return v_flex()
      .id(`port-row-${entry.id}`)
      .flex_none()
      .px(10)
      .py(8)
      .gap(4)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.surface)
      .hover(s => s.bg(t.hover))
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .min_w(0)
          .child(
            div()
              .size(7)
              .flex_none()
              .rounded_full()
              .bg(dotColor)
              .tooltip(entry.reachable ? `Listening on ${entry.bind}` : `Loopback only on remote (${entry.bind})`)
          )
          .child(
            div()
              .flex_none()
              .text_size(13)
              .font_semibold()
              .text_color(t.foreground)
              .when(Boolean(mono), el => el.font_family(mono))
              .child(`:${entry.port}`)
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(12.5)
              .font_medium()
              .text_color(t.foreground)
              .tooltip(entry.service)
              .child(entry.service)
          )
          .child(
            h_flex()
              .flex_none()
              .gap(2)
              .items_center()
              .when(entry.reachable, el =>
                el.child(
                  this.iconButton(
                    `port-open-${entry.id}`,
                    "external",
                    `Open ${entry.url}`,
                    (_e, cx) => { cx.stop_propagation(); cx.open_url(entry.url); },
                    t
                  )
                )
              )
              .child(
                this.iconButton(
                  `port-copy-${entry.id}`,
                  copied ? "check" : "copy",
                  copied ? "Copied" : copyTip,
                  (_e, cx) => { cx.stop_propagation(); this.copyText(entry.id, copyValue, cx); },
                  t,
                  copied ? t.done : null
                )
              )
              .when(!confirming && !stopping, el =>
                el.child(
                  this.iconButton(
                    `port-stop-${entry.id}`,
                    "stop",
                    stopTip,
                    (_e, cx) => { cx.stop_propagation(); this.armStop(entry, cx); },
                    t
                  )
                )
              )
              .when(confirming && !stopping, el =>
                el.child(
                  div()
                    .id(`port-confirm-${entry.id}`)
                    .h(22)
                    .px(7)
                    .flex_none()
                    .flex()
                    .items_center()
                    .rounded(5)
                    .cursor_pointer()
                    .bg(tint(t.ansi1, "29"))
                    .text_size(11)
                    .font_semibold()
                    .text_color(t.ansi1)
                    .hover(s => s.bg(tint(t.ansi1, "40")))
                    .tooltip(`Click again to ${stopTip.toLowerCase()}`)
                    .on_mouse_down("left", stopProp)
                    .on_click((_e, cx) => { cx.stop_propagation(); this.armStop(entry, cx); })
                    .child("Stop?")
                )
              )
              .when(stopping, el =>
                el.child(
                  div()
                    .px(6)
                    .text_size(11)
                    .text_color(t.dim)
                    .child("Stopping…")
                )
              )
          )
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .min_w(0)
          .child(this.badge(bindLabel, bindColor, tint(bindColor, "1f")))
          .when(Boolean(entry.relCwd), el =>
            el.child(this.badge(entry.relCwd, t.accent, tint(t.accent, "1f")))
          )
          .when(Boolean(entry.unit), el =>
            el.child(this.badge(entry.unit, t.ansi4, tint(t.ansi4, "1f")))
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(11)
              .text_color(t.muted)
              .child(metaParts.join(" · "))
          )
      )
      .when(Boolean(entry.command), el =>
        el.child(
          div()
            .min_w(0)
            .truncate()
            .text_size(11)
            .text_color(t.dim)
            .tooltip(entry.command)
            .child(entry.command)
        )
      );
  }

  sectionHeading(text, count, t) {
    return h_flex()
      .px(4)
      .pt(6)
      .pb(2)
      .gap(6)
      .items_center()
      .child(
        div()
          .text_size(10.5)
          .font_semibold()
          .text_color(t.dim)
          .child(text.toUpperCase())
      )
      .child(
        div()
          .text_size(10.5)
          .text_color(t.dim)
          .child(String(count))
      );
  }

  render(cx) {
    if (!checking()) {
      if (locKey() !== this.context?.key) this.refresh(cx, true);
      else this.tick(cx);
    }

    const t = theme();
    const s = settings();
    const mono = typeof s?.font_family === "string" ? s.font_family : null;
    const bare = props()?.bare === true;
    const loc = location();
    const data = this.data;
    const repoLabel = data?.meta?.repoName || loc.cwd?.split(/[\\/]/).filter(Boolean).pop() || loc.spaceName || "";
    const hostLabel = loc.on || data?.meta?.host || "this machine";

    const current = data?.current ?? [];
    const worktree = data?.worktree ?? [];
    const internalRepo = data?.internalRepo ?? [];
    const other = data?.other ?? [];
    const repoCount = current.length + worktree.length;
    const allCount = repoCount + other.length;

    const pill = (id, label, active, onClick) =>
      div()
        .id(id)
        .h(22)
        .px(7)
        .flex_none()
        .flex()
        .items_center()
        .rounded(5)
        .cursor_pointer()
        .text_size(11.5)
        .when(active, el => el.bg(t.selected).text_color(t.foreground).font_medium())
        .when(!active, el => el.text_color(t.muted).hover(st => st.bg(t.hover).text_color(t.foreground)))
        .on_mouse_down("left", stopProp)
        .on_click(onClick)
        .child(label);

    const rows = [];
    if (data) {
      if (this.scope === "repo") {
        if (current.length > 0) {
          if (worktree.length > 0) {
            const label = data.meta.branch ? `This checkout · ${data.meta.branch}` : "This checkout";
            rows.push(this.sectionHeading(label, current.length, t));
          }
          for (const e of current) rows.push(this.renderRow(e, t, mono, cx));
        }
        if (worktree.length > 0) {
          rows.push(this.sectionHeading("Other worktrees", worktree.length, t));
          for (const e of worktree) rows.push(this.renderRow(e, t, mono, cx));
        }
        if (this.showInternal && internalRepo.length > 0) {
          rows.push(this.sectionHeading("Agent & editor internal", internalRepo.length, t));
          for (const e of internalRepo) rows.push(this.renderRow(e, t, mono, cx));
        }
      } else {
        if (current.length > 0) {
          rows.push(this.sectionHeading(repoLabel || "This checkout", current.length, t));
          for (const e of current) rows.push(this.renderRow(e, t, mono, cx));
        }
        if (worktree.length > 0) {
          rows.push(this.sectionHeading("Other worktrees", worktree.length, t));
          for (const e of worktree) rows.push(this.renderRow(e, t, mono, cx));
        }
        if (other.length > 0) {
          rows.push(this.sectionHeading(`Other on ${hostLabel}`, other.length, t));
          for (const e of other) rows.push(this.renderRow(e, t, mono, cx));
        }
        if (this.showInternal && internalRepo.length > 0) {
          rows.push(this.sectionHeading("Agent & editor internal", internalRepo.length, t));
          for (const e of internalRepo) rows.push(this.renderRow(e, t, mono, cx));
        }
      }
    }

    const emptyMessage = this.error
      ? this.error
      : this.loading && !data
        ? "Scanning listening ports…"
        : this.scope === "repo"
          ? (repoLabel ? `No listening ports in ${repoLabel}` : "No listening ports in this folder")
          : `No listening ports on ${hostLabel}`;

    return v_flex()
      .id("ports")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .text_color(t.foreground)
      .text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(
        h_flex()
          .h(bare ? 32 : 42)
          .flex_none()
          .px(14)
          .gap(8)
          .items_center()
          .when(bare, el => el.text_size(12.5))
          .when(!bare, el => el.border_b(1).border_color(t.border))
          .child((bare ? div().font_medium() : div().font_semibold()).child("Ports"))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(bare ? 12 : 12)
              .text_color(t.dim)
              .child(repoLabel)
          )
          .child(
            h_flex()
              .flex_none()
              .gap(2)
              .items_center()
              .child(
                pill(
                  "ports-scope-repo",
                  repoCount > 0 ? `Repo (${repoCount})` : "Repo",
                  this.scope === "repo",
                  (_e, cx) => { this.scope = "repo"; cx.notify(); }
                )
              )
              .child(
                pill(
                  "ports-scope-all",
                  allCount > 0 ? `All (${allCount})` : "All",
                  this.scope === "all",
                  (_e, cx) => { this.scope = "all"; cx.notify(); }
                )
              )
          )
          .child(
            div()
              .id("ports-refresh")
              .size(24)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .rounded(6)
              .cursor_pointer()
              .text_color(t.muted)
              .hover(st => st.bg(t.hover).text_color(t.foreground))
              .accessibility_label("Refresh ports")
              .tooltip("Refresh ports")
              .on_mouse_down("left", stopProp)
              .on_click((_e, cx) => this.refresh(cx, true))
              .child(
                this.loading
                  ? svg(ICON("refresh")).size(13).spin(900)
                  : svg(ICON("refresh")).size(13)
              )
          )
      )
      .child(
        v_flex()
          .id("ports-list")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .p(8)
          .gap(6)
          .children(rows)
          .when(rows.length === 0, el =>
            el.child(
              v_flex()
                .p(10)
                .gap(8)
                .child(div().text_size(12.5).text_color(this.error ? t.ansi1 : t.muted).child(emptyMessage))
                .when(!this.error && !(this.loading && !data) && this.scope === "repo", el =>
                  el.child(
                    div()
                      .text_size(11.5)
                      .text_color(t.dim)
                      .child("Dev servers started in this repo or its worktrees appear here automatically.")
                  )
                )
                .when(!this.error && this.scope === "repo" && other.length > 0, el =>
                  el.child(
                    div()
                      .id("ports-show-all")
                      .self_start()
                      .px(9)
                      .py(4)
                      .rounded(6)
                      .cursor_pointer()
                      .bg(t.raised)
                      .border_1()
                      .border_color(t.border)
                      .text_size(11.5)
                      .text_color(t.foreground)
                      .hover(st => st.bg(t.hover))
                      .on_click((_e, cx) => { this.scope = "all"; cx.notify(); })
                      .child(`Show all ${other.length} on ${hostLabel}`)
                  )
                )
            )
          )
          .when(internalRepo.length > 0, el =>
            el.child(
              h_flex()
                .id("ports-toggle-internal")
                .px(6)
                .py(4)
                .rounded(6)
                .cursor_pointer()
                .text_size(11)
                .text_color(t.dim)
                .hover(st => st.bg(t.hover).text_color(t.muted))
                .on_click((_e, cx) => { this.showInternal = !this.showInternal; cx.notify(); })
                .child(
                  this.showInternal
                    ? `Hide ${internalRepo.length} agent/editor ${internalRepo.length === 1 ? "port" : "ports"}`
                    : `${internalRepo.length} agent/editor ${internalRepo.length === 1 ? "port" : "ports"} hidden · Show`
                )
            )
          )
      );
  }
}
