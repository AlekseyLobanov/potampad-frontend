#!/bin/sh
set -eu

backend_sha=726bcec04539501071c177b27692e3c3f9eb3005
workdir=$1

curl -fsSL --max-time 60 "https://codeload.github.com/AlekseyLobanov/potampad/tar.gz/$backend_sha" \
    -o "$workdir/backend.tar.gz"
mkdir "$workdir/backend"
tar -xzf "$workdir/backend.tar.gz" -C "$workdir/backend" --strip-components=1
