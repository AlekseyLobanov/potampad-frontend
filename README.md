# PotamPad web editor

[![CI](https://github.com/AlekseyLobanov/potampad-frontend/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/AlekseyLobanov/potampad-frontend/actions/workflows/ci.yml)
[![Coverage Status](https://coveralls.io/repos/github/AlekseyLobanov/potampad-frontend/badge.svg?branch=master)](https://coveralls.io/github/AlekseyLobanov/potampad-frontend?branch=master)
[![License](https://img.shields.io/badge/license-AGPL--3.0--only-blue)](LICENSE)

This is the Svelte 5, TypeScript and CodeMirror 6 client for
[PotamPad](https://github.com/AlekseyLobanov/potampad), a self-hosted collaborative
code editor. Participants edit together and see live cursors. Reviewers can
browse the timeline, replay edits and compare revisions while the live
document continues to change.

**To run the complete application, start with the
[PotamPad quick start](https://github.com/AlekseyLobanov/potampad#quick-start).**
It builds one executable containing the server and this editor.

## Development

Clone both repositories side by side. Install Go 1.27.5, GNU Make and
Node.js 22.12+ with npm. Use two terminals.

In a fresh [server checkout](https://github.com/AlekseyLobanov/potampad),
configure SQLite and set the public origin to the Vite URL so browser requests
pass the server's origin check.

```sh
cd potampad
sed -e 's/0.0.0.0:8080/127.0.0.1:8080/' -e 's/localhost:8080/localhost:5173/' config.example.toml > config.toml
make build
./bin/potampad migrate up --config config.toml
./bin/potampad serve --config config.toml
```

In this checkout, start Vite and open [localhost:5173](http://localhost:5173).

```sh
cd potampad-frontend
npm ci
npm run dev -- --host 127.0.0.1
```

Vite proxies `/api` (including WebSockets) and `/healthz` to
`http://127.0.0.1:8080`. Set `POTAMPAD_BACKEND_URL` before starting Vite
to change the upstream. Keep the public origin aligned with the browser URL.

## Checks and builds

- `make check` runs Svelte diagnostics, Vitest and the production build.
- `npm run coverage` measures TypeScript and Svelte sources with V8. CI sends
  `coverage/lcov.info` to Coveralls. The browser suite runs separately.
- `npm run build` writes the assets to `dist/`. Embed them in the Go server
  using the quick start above.

To include the Go and CodeMirror compatibility test, build the probe from
the adjacent server checkout and pass its location to Vitest.

```sh
(cd ../potampad && go build -o bin/syncprobe ./cmd/syncprobe)
SYNC_PROBE="$PWD/../potampad/bin/syncprobe" npm test
```

To exercise live collaboration, install Python Playwright and its Chromium
browser. Run the following against a disposable instance with public room
creation and custom aliases enabled. The tests create rooms and edit their contents.

```sh
BASE_URL=http://localhost:5173 python3 tests/e2e/editor.py
BASE_URL=http://localhost:5173 python3 tests/e2e/river.py
BASE_URL=http://localhost:5173 POTAMPAD_E2E_TRANSPORT=sse python3 tests/e2e/river.py
```

Report [editor issues](https://github.com/AlekseyLobanov/potampad-frontend/issues)
here. For deployment, protocol or storage issues, use the
[main tracker](https://github.com/AlekseyLobanov/potampad/issues).

## License

[GNU AGPL v3.0 only](LICENSE)
