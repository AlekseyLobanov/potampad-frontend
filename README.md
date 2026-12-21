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

- `make doctor` verifies Node.js 22.12+, npm and the Go version required by
  `runtime/yaegi/go.mod`. `make bootstrap` installs the tracked npm lockfile.
- `make check-fast` runs Prettier, Svelte diagnostics and Vitest.
- `make check` runs Prettier and Svelte diagnostics, runs Vitest once with
  coverage gates, and builds `dist/`.
- `make coverage` covers TypeScript and Svelte sources with V8. The global
  minima are 38% lines, 34% branches, 39% functions and 36% statements.
  The report is written to `coverage/lcov.info`. Chromium tests run separately.

For Go and CodeMirror compatibility, build the probe from the adjacent
server checkout and pass its absolute path to `make test-compat`.

```sh
(cd ../potampad && go build -mod=readonly -o bin/syncprobe ./cmd/syncprobe)
make test-compat SYNC_PROBE="$(cd ../potampad && pwd)/bin/syncprobe"
```

The browser matrix requires Python Playwright and its matching Chromium.
Use a disposable PotamPad instance with a fresh SQLite database, public room
creation, custom aliases and an admin token generated for that instance.
The tests create rooms and edit their contents. River exercises admin
operations including permanent deletion. Stop the instance and discard its
database afterwards to remove rooms left by the other scenarios.

```sh
BASE_URL=http://localhost:5173 POTAMPAD_E2E_ADMIN_TOKEN="$(cat /path/to/test-token)" make e2e
```

GitHub and GitLab run `npm ci` and `make check`. GitHub submits LCOV to
Coveralls. GitLab retains the bundle and LCOV for one week. Each provider
runs a separate compatibility job with another npm install, a build of
`syncprobe` from a pinned public server revision, and the targeted Vitest
run. Chromium runs locally until a public backend supports presence for
clients using pure HTTP polling and the full matrix passes.

Report [editor issues](https://github.com/AlekseyLobanov/potampad-frontend/issues)
here. For deployment, protocol or storage issues, use the
[main tracker](https://github.com/AlekseyLobanov/potampad/issues).

## License

[GNU AGPL v3.0 only](LICENSE)
