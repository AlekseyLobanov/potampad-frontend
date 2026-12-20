#!/bin/sh
# Install the pinned WASM toolchain in the Node CI job.
set -eu

case "$(uname -m)" in
    x86_64) arch=amd64; checksum=63d339f0da5ab53635a56f2490a7984dfe12dfcff22ad749f63edaf590168445 ;;
    aarch64) arch=arm64; checksum=3450b45a3f9ee8568792736a5c5e70a1f2e9b36c35a8f74958c03e51d7d92bec ;;
    *) printf '%s\n' 'Unsupported CI architecture' >&2; exit 1 ;;
esac
archive="go1.27.1.linux-$arch.tar.gz"
destination="$1"
mkdir -p "$destination"
(
    cd "$destination"
    curl -fsSLo "$archive" "https://go.dev/dl/$archive"
    printf '%s  %s\n' "$checksum" "$archive" | sha256sum -c -
    tar -xzf "$archive"
    rm "$archive"
)
