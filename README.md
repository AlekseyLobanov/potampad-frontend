# PotamPad web editor

[![CI](https://github.com/AlekseyLobanov/potampad-frontend/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/AlekseyLobanov/potampad-frontend/actions/workflows/ci.yml)
[![Coverage Status](https://coveralls.io/repos/github/AlekseyLobanov/potampad-frontend/badge.svg?branch=master)](https://coveralls.io/github/AlekseyLobanov/potampad-frontend?branch=master)
[![License](https://img.shields.io/badge/license-AGPL--3.0--only-blue)](LICENSE)

This is the Svelte 5, TypeScript and CodeMirror 6 client for
[PotamPad](https://github.com/AlekseyLobanov/potampad), a self-hosted collaborative
code editor. Participants edit together and see live cursors. Reviewers can
browse the timeline, replay edits and compare revisions while the live
document continues to change. Room group review provides a live group overview,
scoped reviewer links, read-only room history and authorized exam controls.

**To run the complete application, start with the
[PotamPad quick start](https://github.com/AlekseyLobanov/potampad#quick-start).**
It builds one executable containing the server and this editor.

## Development

See the [UI language guide](docs/ui-language.md) for product terms and interface copy.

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

## Go execution in the browser

Run evaluates one `package main` file with `func main()` using Yaegi 0.16.3
and WebAssembly in an isolated, disposable worker. Input is immediately EOF.
The interpreter exposes the following exact standard-library import paths:

```text
bufio bytes cmp container/heap container/list container/ring context
crypto/sha256 encoding encoding/base32 encoding/base64 encoding/binary
encoding/csv encoding/hex encoding/json encoding/xml errors fmt hash
hash/adler32 hash/crc32 hash/crc64 hash/fnv html index/suffixarray io maps
math math/big math/bits math/cmplx math/rand net/netip net/url path regexp
regexp/syntax slices sort strconv strings sync sync/atomic text/scanner
text/tabwriter time unicode unicode/utf16 unicode/utf8
```

The available APIs depend on Yaegi's Go standard-library bindings and generic
implementations. `cmp.Compare`, `maps.DeleteFunc`, `slices.Contains`
and `container/heap` with user-defined heap types work in the browser.
`maps.Clone` and `slices.Sort` currently fail. Select receive assignments to existing variables are handled by
a runtime workaround. More complex receive destinations and labelled control
flow can encounter Yaegi limitations. Filesystem, network, OS and module
imports are unavailable. An unsupported import reports its source position.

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

### Chromium matrix

Use Python 3.11+ with Playwright 1.66.1 and the Chromium downloaded by that
version of Playwright. On supported Linux runners, with permission to install
the browser's system libraries:

```sh
sh scripts/ci-playwright.sh /path/to/venv
```

For local acceptance, start the frontend and a compatible backend as described
under Development. Use a disposable instance with a fresh SQLite database,
public room creation, custom aliases, and a one-time token configured via
`[admin].token_file` for River. Align `[server].public_url` with `BASE_URL`.
Set `BASE_URL` for the matrix and individual suites. River and the Room Groups
scenarios receive the admin token.
Run the targets serially on a given instance. River changes instance settings
and permanently deletes test rooms. Discard the database after testing.

| Target               | Scenarios                                                                | Admin token |
| -------------------- | ------------------------------------------------------------------------ | ----------- |
| `e2e-smoke`          | Editor and run history                                                   |             |
| `e2e-collaboration`  | River over WS fallback and SSE, including admin                          | Required    |
| `e2e-execution`      | Execution over WS and SSE                                                |             |
| `e2e-http`           | Polling presence and execution over HTTP                                 |             |
| `e2e-public`         | Smoke, collaboration and execution                                       | Required    |
| `e2e-classroom`      | Room Groups, accepted action recovery, delayed lists and reviewer drafts | Required    |
| `e2e`                | Public suites, HTTP, authorship, rename, Room Groups and CDP editor      | Required    |
| `e2e-admin`          | Metrics, legend and settings (context and verification initially off)    | Required    |
| `e2e-context`        | Context tracking and history refresh policy (context initially on)       | Required    |
| `e2e-sandbox`        | Embedded execution isolation for Python and Go                           |             |
| `e2e-blocks`         | Seven teaching-block cases per WS, SSE and HTTP                          | Required    |
| `e2e-capacity-local` | Single instance with `CAPACITY_LIMIT=1` or `2`                           |             |
| `e2e-capacity`       | Editing admission at limits 1 and 2                                      |             |

The authorship scenarios cover WS, SSE, HTTP and a WS reviewer observing an HTTP
author. They verify the name after the last author tab closes and the name saved
with each run when an author renames between runs on the same revision.

```sh
BASE_URL=http://localhost:5173 POTAMPAD_E2E_ADMIN_TOKEN="$(cat /path/to/test-token)" \
  make e2e PYTHON=/path/to/venv/bin/python
```

Local acceptance also requires `make e2e-capacity`. Start two disposable
instances of the compatible pair, each with a fresh SQLite database and its own
origin. Set `[room_defaults].max_participants` to 1 on the first instance and 2
on the second. The scenarios check the server's reported limit and exercise
WS, SSE and HTTP.

```sh
CAPACITY_LIMIT_1_URL=http://localhost:5174 CAPACITY_LIMIT_2_URL=http://localhost:5175 \
  make e2e-capacity PYTHON=/path/to/venv/bin/python
```

GitHub and GitLab run `npm ci` and `make check`. GitHub submits LCOV to
Coveralls. GitLab retains the bundle and LCOV for one week. Each provider also
runs the Go probe and a required Chromium job using backend
`a9275459c1b6f4c9e94e74b73ef9f83fd5efe849`. The two jobs share the public pin in
`scripts/ci-backend.sh`. The Chromium job builds from public source, starts a
matching embedded runtime registry, starts a fresh loopback SQLite instance and
Vite, and runs `e2e-public` within its existing matrix deadline. It uploads no
browser artifacts. To reproduce it after `npm ci`:

```sh
/path/to/venv/bin/python scripts/ci-e2e.py e2e-public
```

For Room Groups, use a clean local backend checkout that implements management
operations. The following command snapshots its committed source, embeds the
matching frontend runtime resources and creates its own loopback SQLite
database, admin token and Vite server; temporary data
and processes are removed at the end. Python 3.12 or newer is required for
the local archive extraction. It uses existing locked frontend dependencies.

```sh
/path/to/venv/bin/python scripts/ci-e2e.py e2e-classroom \
  --backend-source /path/to/clean/backend
```

Use the same `--backend-source` option with `e2e` for the full matrix. On an
already running disposable instance, `make e2e-classroom` uses `BASE_URL` and
`POTAMPAD_E2E_ADMIN_TOKEN`. It checks operation completion, accepted POST plus
failed status reads, lost POST responses, late sorting responses, reviewer
metadata conflicts and draft recovery.

### Additional local profiles and performance

Run each conflicting configuration on a fresh stand. The stand launcher selects
context tracking for `e2e-context`, enables metrics/history, disables verification,
and requires explicit capacity for `e2e-capacity-local`. The default launcher uses
Vite. For production scenarios specify `--embedded`.

```sh
python scripts/ci-e2e.py e2e-admin --backend-source ../backend --embedded
python scripts/ci-e2e.py e2e-context --backend-source ../backend --embedded
python scripts/ci-e2e.py e2e-sandbox --backend-source ../backend --embedded
python scripts/ci-e2e.py e2e-blocks --backend-source ../backend --embedded
python scripts/ci-e2e.py e2e-capacity-local --backend-source ../backend --embedded --capacity-limit 1
python scripts/ci-e2e.py e2e-capacity-local --backend-source ../backend --embedded --capacity-limit 2
```

The local `e2e` target also runs `editor_advanced.py`: Chromium CDP composition,
concurrent input, pending undo/redo and clipboard paste near the document limit.
CDP composition exercises browser input events but does not replace a manual OS
IME test. The standalone sandbox test supports an isolated HTML fixture and
`--embedded`; the local acceptance uses the latter. The teaching-block test can
also be run directly with `TEACHING_BLOCKS=1`, `TRANSPORT=ws|sse|http` and the
administration token. No extra integration groups are scheduled in CI.

```sh
python scripts/ci-e2e.py perf-smoke --backend-source ../backend --embedded
python scripts/ci-e2e.py perf-full --backend-source ../backend --embedded
```

On an existing disposable embedded production instance, set `BASE_URL` and run
`make perf-smoke` or `make perf-full` with the same Python environment. The smoke
suite measures sequential and scheduled keyboard input in short and large
documents, Run latency for Python/Go, and gzip bytes of initial JS/CSS requests.
The full suite also measures history UI and synchronization for 2/5 clients over
WS/SSE/HTTP at configured edit-path delays of 50/500/1500 ms. Compare equivalent
profiles with fresh data and a fixed browser/environment. Double rAF is a
scheduling observation; it does not measure paint or INP. History uses real
revisions and a synthetic one-hour chart fixture. Sync delays are injected in
the browser transport paths, not measured network RTT. The local Run p95 budget
remains 100 ms. Optional controls: `editor_perf.py --delay-ms 60`,
`EXECUTION_TEST_DELAY_MS=150 execution_perf.py`, `sync_perf.py --drop-sample`.
Performance commands emit JSON samples and require verified results; raw samples
should stay outside Git. These commands are separate from CI and `make check`.

Report [editor issues](https://github.com/AlekseyLobanov/potampad-frontend/issues)
here. For deployment, protocol or storage issues, use the
[main tracker](https://github.com/AlekseyLobanov/potampad/issues).

## License

[GNU AGPL v3.0 only](LICENSE)

Settings have five sections. In **Protection**, verification switches are
visible immediately; work factors, identity tracking and the request-budget
table are under **Additional settings**. Validation errors preserve the draft,
explain recovery and link to the affected field, including hidden advanced
fields. Participant context tracking is under **History and analytics** and
applies to new rooms.

The settings/context acceptance check uses a disposable instance with context
tracking and verification initially disabled and no verification secret:

```sh
BASE_URL=http://localhost:5173 POTAMPAD_E2E_ADMIN_TOKEN="$(cat /path/to/test-token)" \
  /path/to/venv/bin/python tests/e2e/admin_settings.py
```

It checks prerequisite and range errors, section navigation, configuration
reset, new-room policy snapshots, context markers without document edits and
responsive timeline labels. Visibility/focus changes are simulated because
headless Chromium keeps test pages visible; offline/reconnect uses actual
browser network emulation. The test changes admin defaults and creates rooms;
use only a disposable instance.
