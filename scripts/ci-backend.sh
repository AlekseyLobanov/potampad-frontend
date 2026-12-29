#!/bin/sh
set -eu

backend_sha=ceacc2c88c6aa9fc78b0e3c0b55076c25e065030
workdir=$1

curl -fsSL --max-time 60 "https://codeload.github.com/AlekseyLobanov/potampad/tar.gz/$backend_sha" \
    -o "$workdir/backend.tar.gz"
mkdir "$workdir/backend"
tar -xzf "$workdir/backend.tar.gz" -C "$workdir/backend" --strip-components=1
