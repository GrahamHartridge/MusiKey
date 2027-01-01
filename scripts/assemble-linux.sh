#!/usr/bin/env bash
# Build MusiKey and put a complete, ready-to-run copy in an empty folder.
#   scripts/assemble-linux.sh <folder>
# Used by install-linux.sh and make-release.sh, so an installed copy and a release are the same.
set -euo pipefail

target="$(cd "$1" && pwd)"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
electron="$root/node_modules/electron/dist"
[ -x "$electron/electron" ] || { echo "Electron is missing. Run 'npm install' and 'node node_modules/electron/install.js' in $root first." >&2; exit 1; }

cd "$root"
ELECTRON_RUN_AS_NODE=1 "$electron/electron" node_modules/typescript/bin/tsc
ELECTRON_RUN_AS_NODE=1 "$electron/electron" build.js

cp -r "$electron/." "$target/"
mv "$target/electron" "$target/musikey"
mv "$target/LICENSE" "$target/LICENSE.electron.txt"
cp LICENSE README.md "$target/"
rm -f "$target/resources/default_app.asar"
bundle="$target/resources/app"
mkdir -p "$bundle/node_modules/@phc" "$bundle/assets"
cp -r package.json dist "$bundle/"
cp assets/public_suffix_list.dat "$bundle/assets/"
cp -r node_modules/argon2 node_modules/node-gyp-build "$bundle/node_modules/"
cp -r node_modules/@phc/format "$bundle/node_modules/@phc/"
# argon2 comes with files for other systems too
find "$bundle/node_modules/argon2/prebuilds" -mindepth 1 -maxdepth 1 ! -name 'linux-*' -exec rm -rf {} +
