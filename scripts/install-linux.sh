#!/usr/bin/env bash
# Install MusiKey into your home folder and add it to the app menu. No root or Node needed.
#   scripts/install-linux.sh              build and install, or update
#   scripts/install-linux.sh --uninstall  remove the app (your keys in ~/.config/musikey are kept)
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
data="${XDG_DATA_HOME:-$HOME/.local/share}"
app="$data/musikey-app"
launcher="$HOME/.local/bin/musikey"
menu="$data/applications/musikey.desktop"
icon="$data/icons/hicolor/256x256/apps/musikey.png"

refresh_menu() {
  update-desktop-database "$data/applications" 2>/dev/null || true
  touch "$data/icons/hicolor" 2>/dev/null || true
}

if [ "${1:-}" = "--uninstall" ]; then
  rm -rf -- "$app"
  rm -f -- "$launcher" "$menu" "$icon"
  refresh_menu
  echo "MusiKey was removed. Your keys are still in ~/.config/musikey."
  exit 0
fi

electron="$root/node_modules/electron/dist"
[ -x "$electron/electron" ] || { echo "Electron is missing. Run 'npm install' in $root first." >&2; exit 1; }
if [ -e "$launcher" ] && ! grep -q "musikey-app" "$launcher"; then
  echo "$launcher already exists and isn't from this installer, so nothing was changed." >&2
  exit 1
fi

cd "$root"
ELECTRON_RUN_AS_NODE=1 "$electron/electron" node_modules/typescript/bin/tsc
ELECTRON_RUN_AS_NODE=1 "$electron/electron" build.js

# Prepare a full copy next to the old one, then swap, so a failed install leaves the old app working
mkdir -p "$data" "$(dirname "$launcher")" "$(dirname "$menu")" "$(dirname "$icon")"
new="$(mktemp -d "$data/musikey-app.new.XXXXXX")"
trap 'rm -rf -- "$new"' EXIT
chmod 755 "$new"
cp -r "$electron/." "$new/"
mv "$new/electron" "$new/musikey"
rm -f "$new/resources/default_app.asar"
bundle="$new/resources/app"
mkdir -p "$bundle/node_modules/@phc"
cp -r package.json dist "$bundle/"
mkdir -p "$bundle/assets"
cp assets/public_suffix_list.dat "$bundle/assets/"
cp -r node_modules/argon2 node_modules/node-gyp-build "$bundle/node_modules/"
cp -r node_modules/@phc/format "$bundle/node_modules/@phc/"

rm -rf -- "$app"
mv "$new" "$app"

cat > "$launcher" <<LAUNCH
#!/bin/sh
exec env -u ELECTRON_RUN_AS_NODE "$app/musikey" "\$@"
LAUNCH
chmod 755 "$launcher"
cp assets/icon.png "$icon"
cat > "$menu" <<MENU
[Desktop Entry]
Type=Application
Name=MusiKey
Comment=Sign in with a song only you can unlock
Exec="$launcher"
Icon=musikey
Terminal=false
Categories=Utility;Security;
StartupWMClass=musikey
MENU
refresh_menu
echo "MusiKey is installed. Open it from your app menu."
