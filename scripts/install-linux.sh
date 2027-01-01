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

if [ -e "$launcher" ] && ! grep -q "musikey-app" "$launcher"; then
  echo "$launcher already exists and isn't from this installer, so nothing was changed." >&2
  exit 1
fi

# Prepare a full copy next to the old one, then swap, so a failed install leaves the old app working
mkdir -p "$data" "$(dirname "$launcher")" "$(dirname "$menu")" "$(dirname "$icon")"
new="$(mktemp -d "$data/musikey-app.new.XXXXXX")"
trap 'rm -rf -- "$new"' EXIT
chmod 755 "$new"
"$root/scripts/assemble-linux.sh" "$new"

rm -rf -- "$app"
mv "$new" "$app"

cat > "$launcher" <<LAUNCH
#!/bin/sh
exec env -u ELECTRON_RUN_AS_NODE "$app/musikey" "\$@"
LAUNCH
chmod 755 "$launcher"
cp "$root/assets/icon.png" "$icon"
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
