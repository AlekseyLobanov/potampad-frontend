#!/bin/sh
set -eu

backend_sha=726bcec04539501071c177b27692e3c3f9eb3005
workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT

curl -fsSL "https://codeload.github.com/AlekseyLobanov/potampad/tar.gz/$backend_sha" \
    -o "$workdir/backend.tar.gz"
mkdir "$workdir/backend"
tar -xzf "$workdir/backend.tar.gz" -C "$workdir/backend" --strip-components=1
go -C "$workdir/backend" build -mod=readonly -o "$workdir/syncprobe" ./cmd/syncprobe
make test-compat SYNC_PROBE="$workdir/syncprobe"
