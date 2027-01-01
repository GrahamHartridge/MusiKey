#!/usr/bin/env bash
# Make the files for a GitHub release, in release/. Needs nfpm (https://nfpm.goreleaser.com).
#   NFPM=/path/to/nfpm scripts/make-release.sh
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
export VERSION="$(python3 -c 'import json; print(json.load(open("package.json"))["version"])')"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
folder="MusiKey-$VERSION-linux-x64"
mkdir "$work/$folder"
scripts/assemble-linux.sh "$work/$folder"
chmod -R u+rwX,go+rX,go-w "$work/$folder"
rm -rf release
mkdir release

tar -C "$work" --owner=0 --group=0 --sort=name -czf "release/$folder.tar.gz" "$folder"

mv "$work/$folder/chrome-sandbox" "$work/chrome-sandbox"
export APP="$work/$folder" SANDBOX="$work/chrome-sandbox"
python3 -c 'import os,sys; sys.stdout.write(os.path.expandvars(open("packaging/nfpm.yaml").read()))' > "$work/nfpm.yaml"
"${NFPM:-nfpm}" package --config "$work/nfpm.yaml" --packager rpm --target "release/musikey-$VERSION-1.x86_64.rpm"

(cd browser-extension && python3 -m zipfile -c "../release/musikey-firefox-extension-$VERSION.zip" *)
(cd release && sha256sum -- * > SHA256SUMS.txt)
ls -lh release
