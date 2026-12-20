#!/bin/sh
# Install the pinned WASM toolchain in the Node CI job.
set -eu

case "$(uname -m)" in
    x86_64) arch=amd64; checksum=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91 ;;
    aarch64) arch=arm64; checksum=6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb ;;
    *) printf '%s\n' 'Unsupported CI architecture' >&2; exit 1 ;;
esac
archive="go1.27.5.linux-$arch.tar.gz"
destination="$1"
mkdir -p "$destination"
(
    cd "$destination"
    curl -fsSLo "$archive" "https://go.dev/dl/$archive"
    printf '%s  %s\n' "$checksum" "$archive" | sha256sum -c -
    tar -xzf "$archive"
    rm "$archive"
)
