# Recipe: Install Ports for Herdr

For an AI agent installing this mod into the user's Herdr desktop app (`~/.config/herdr-app`, or `$HERDR_APP_HOME`).

Read `~/.config/herdr-app/AGENTS.md` first if you haven't already.

## Steps

1. **Copy the mods into `$APP_HOME/mods/`** (where `APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"`):
   - Copy `mods/ports/` → `$APP_HOME/mods/ports/`
   - If the user uses Herdr's default `main` layout (no custom layout yet):
     - Copy `mods/sheet-tabs-ports/` → `$APP_HOME/mods/sheet-tabs-ports/`
     - Copy `layouts/herdr-ports.json` → `$APP_HOME/layouts/herdr-ports.json`
   - If the user already uses a personal/cloned layout with a `panel-body` stack:
     - Add `{ "id": "ports", "type": "block", "content": { "mod": "ports", "props": { "bare": true } } }` to their layout's `panel-body` stack children.
     - If their tab bar still points to `"sheet-tabs"`, point it to `"sheet-tabs-ports"` (after copying `mods/sheet-tabs-ports/`); otherwise add a button calling `run("layout.select", { stack: "panel-body", child: "ports" })` and `run("layout.show", { id: "panel" })`.
   - Never edit Herdr's shipped read-only `main.json` or `mods/sheet-tabs/` directly.

2. **Check every installed mod:**

   ```sh
   herdr-app check "$APP_HOME/mods/ports"
   herdr-app check "$APP_HOME/mods/sheet-tabs-ports"
   ```

3. **Switch to the layout (if `herdr-ports.json` was installed):**

   ```sh
   herdr-app do layout.switch '{"name":"herdr-ports"}'
   ```

4. **No remote setup required:** The mod probes remote SSH machines automatically via `exec(..., { on })`.
