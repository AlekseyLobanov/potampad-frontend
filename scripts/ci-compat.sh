#!/bin/sh
set -eu

workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT

sh scripts/ci-backend.sh "$workdir"
go -C "$workdir/backend" build -mod=readonly -o "$workdir/syncprobe" ./cmd/syncprobe
make test-compat SYNC_PROBE="$workdir/syncprobe"
