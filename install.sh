#!/bin/sh
# Installs the Ports mod and "Herdr + Ports" layout into the Herdr desktop app folder.
# Run this on the machine where the Herdr desktop app runs (e.g. your Mac).
# No helper install is needed on remote Linux machines — the mod probes ports directly
# through herdr-core's `exec(..., { on })`.
#
# Any existing differing file is backed up beside the new one as <file>.bak-<time>.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
stamp=$(date +%Y%m%d-%H%M%S)
app=${HERDR_APP_HOME:-$HOME/.config/herdr-app}

put() {
  mkdir -p "$(dirname "$2")"
  if [ -e "$2" ] && ! cmp -s "$1" "$2"; then
    cp "$2" "$2.bak-$stamp"
    echo "  kept existing $(basename "$2") as $(basename "$2").bak-$stamp"
  fi
  cp "$1" "$2"
}

echo "Installing Herdr Ports into $app"

put "$here/layouts/herdr-ports.json" "$app/layouts/herdr-ports.json"

for mod in ports sheet-tabs-ports; do
  (cd "$here/mods/$mod" && find . -type f) | while read -r f; do
    rel=${f#./}
    put "$here/mods/$mod/$rel" "$app/mods/$mod/$rel"
  done
done

cat <<EOF

Installed:
  $app/mods/ports/
  $app/mods/sheet-tabs-ports/
  $app/layouts/herdr-ports.json

Verify and switch to the layout:
  herdr-app check "$app/mods/ports"
  herdr-app check "$app/mods/sheet-tabs-ports"
  herdr-app do layout.switch '{"name":"herdr-ports"}'

You can always switch back with Ctrl-Shift-L (or Ctrl-Alt-Shift-Escape for the default layout).
EOF
