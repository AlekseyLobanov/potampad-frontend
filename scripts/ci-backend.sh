#!/bin/sh
set -eu

backend_sha=a9275459c1b6f4c9e94e74b73ef9f83fd5efe849
workdir=$1

curl -fsSL --max-time 60 "https://codeload.github.com/AlekseyLobanov/potampad/tar.gz/$backend_sha" \
    -o "$workdir/backend.tar.gz"
mkdir "$workdir/backend"
tar -xzf "$workdir/backend.tar.gz" -C "$workdir/backend" --strip-components=1
