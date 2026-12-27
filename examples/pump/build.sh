#!/bin/sh
# Build a reviewed source archive into a new wasm32-wasi command.
# Only the indicated files are compiled. No upstream build scripts run.
set -eu
archive=${1:?Pass the EPANET v2.3.5 source archive and a new output filename}
out=${2:?Give a new output filename}
test ! -e "$out" || { echo "Output exists" >&2; exit 1; }
digest=7b223fa5fe0cd3c46c6cff2e7c60b9fc7723d05d73a25f93402da42bf2a05d9e
actual=$(node -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(process.argv[1])).digest("hex"))' "$archive")
test "$digest" = "$actual" || { echo "Wrong EPANET archive" >&2; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
here=$(dirname "$0")
root=EPANET-2.3.5
dir="$work/$root"
tar -xzf "$archive" -C "$work" "$root/src" "$root/include" "$root/example-networks/Net1.inp" "$root/LICENSE" "$root/AUTHORS"
for f in LICENSE AUTHORS; do cmp "$dir/$f" "$here/$f"; done
cmp "$dir/example-networks/Net1.inp" "$here/Net1.inp"
patch -d "$dir/src" -p1 < "$here/wasi.patch"
export LC_ALL=C
"${WASI_CC:-wasm32-wasi-clang}" -O2 -Wl,--strip-all -Wl,--max-memory=134217728 \
    -I"$dir/src" -I"$dir/include" -ffp-contract=off -ffunction-sections -fdata-sections \
    -Wl,--gc-sections "$here/main.c" "$dir"/src/*.c -lm -o "$out"
