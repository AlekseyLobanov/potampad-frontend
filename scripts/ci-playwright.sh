#!/bin/sh
set -eu

python3 -m venv "$1"
"$1/bin/python" -m pip install 'playwright==1.66.1'
"$1/bin/python" -m playwright install --with-deps chromium
