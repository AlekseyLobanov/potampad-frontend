# Testing the editor

Run commands from `potampad-frontend/` with the server next to it in `../potampad`.
See [development](../README.md#development) for toolchain setup. Use disposable
instances for browser tests. Tests change settings and permanently delete rooms.
Never point them at a shared deployment or the public demo.

## Local checks

- `make doctor` verifies Node.js 22.12+, npm and the Go version required by
  `runtime/yaegi/go.mod`. `make bootstrap` installs the tracked npm lockfile.
- `make check-fast` runs Prettier, Svelte diagnostics and Vitest.
- `make check` runs Prettier and Svelte diagnostics, runs Vitest once with
  coverage gates, and builds `dist/`.
- `make coverage` covers TypeScript and Svelte sources with V8. The global
  minima are 38% lines, 34% branches, 39% functions and 36% statements.
  The report is written to `coverage/lcov.info`. Chromium tests run separately.

## Compatibility

For Go and CodeMirror compatibility, build the probe from the adjacent
server checkout and pass its absolute path to `make test-compat`.

```sh
(cd ../potampad && go build -mod=readonly -o bin/syncprobe ./cmd/syncprobe)
make test-compat SYNC_PROBE="$(cd ../potampad && pwd)/bin/syncprobe"
```

## Browser tests

Use Playwright 1.66.1 and the Chromium downloaded by that version. Use Python
3.12+ for local backend snapshots. Python 3.11+ works with the pinned CI
source. On supported Linux machines the setup script creates a virtual
environment and installs browser system libraries. Run it only on a host where
you can install those libraries.

```sh
sh scripts/ci-playwright.sh /path/to/venv
```

After `npm ci`, choose a clean server checkout. The launcher snapshots committed
source, builds the matching editor and runtime registry, creates a temporary
SQLite database and starts a loopback server. It supplies test credentials
and removes temporary data and processes when done. The default uses Vite.
Use `--embedded` to exercise the production bundle.

```sh
/path/to/venv/bin/python scripts/ci-e2e.py e2e-execution --backend-source ../potampad --embedded
/path/to/venv/bin/python scripts/ci-e2e.py e2e-classroom --backend-source ../potampad --embedded
/path/to/venv/bin/python scripts/ci-e2e.py e2e --backend-source ../potampad
```

## Choosing a suite

River tests collaboration and administration across transport changes.
Classroom tests include operation recovery after lost responses, late sorting
results, reviewer metadata conflicts and draft recovery.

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

## Testing an existing disposable instance

Build matching runtime resources into the server. Use fresh SQLite storage,
public creation, custom aliases and a dedicated administrator token supplied
through `admin.token_file`. Match `server.public_url` to `BASE_URL`.
Run targets serially on one instance. Discard its database after testing.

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

## CI and release revisions

The CI pin exercises a known server revision. A product release selects its
editor through `frontend.lock` in the server tag. To test a different server
revision locally, use `--backend-source` as shown above.

GitHub and GitLab run `npm ci` and `make check`. GitHub submits LCOV to
Coveralls. GitLab retains the bundle and LCOV for one week. Each provider also
runs the Go probe and a required Chromium job using backend
`a9275459c1b6f4c9e94e74b73ef9f83fd5efe849`. The two jobs share the public pin in
`scripts/ci-backend.sh`. The Chromium job builds from public source, starts a
matching embedded runtime registry, starts a fresh loopback SQLite instance and
Vite, and runs `e2e-public` within its existing matrix deadline. It uploads no
browser artifacts. Run this after `npm ci` to reproduce the job.

```sh
/path/to/venv/bin/python scripts/ci-e2e.py e2e-public
```

## Additional configurations

Use a fresh instance for each configuration. The launcher enables context
tracking for `e2e-context`, enables metrics and history, disables verification
and requires an explicit capacity for `e2e-capacity-local`. Activate the
Playwright environment first.

```sh
python scripts/ci-e2e.py e2e-admin --backend-source ../potampad --embedded
python scripts/ci-e2e.py e2e-context --backend-source ../potampad --embedded
python scripts/ci-e2e.py e2e-sandbox --backend-source ../potampad --embedded
python scripts/ci-e2e.py e2e-blocks --backend-source ../potampad --embedded
python scripts/ci-e2e.py e2e-capacity-local --backend-source ../potampad --embedded --capacity-limit 1
python scripts/ci-e2e.py e2e-capacity-local --backend-source ../potampad --embedded --capacity-limit 2
```

The local `e2e` target also runs `editor_advanced.py` to cover Chromium CDP composition,
concurrent input, pending undo/redo and clipboard paste near the document limit.
CDP composition exercises browser input events but does not replace a manual OS
IME test. The standalone sandbox test supports an isolated HTML fixture and
`--embedded`. The local acceptance uses the latter. The teaching-block test can
also be run directly with `TEACHING_BLOCKS=1`, `TRANSPORT=ws|sse|http` and the
administration token. No extra integration groups are scheduled in CI.

## Administration checks

Settings have five sections. In **Protection**, verification switches are
visible immediately. Work factors, identity tracking and the request-budget
table are under **Additional settings**. Validation errors preserve the draft,
explain recovery and link to the affected field, including hidden advanced
fields. Participant context tracking is under **History and analytics** and
applies to new rooms.

The settings/context acceptance check uses a disposable instance with context
tracking and verification initially disabled and no verification secret.

```sh
BASE_URL=http://localhost:5173 POTAMPAD_E2E_ADMIN_TOKEN="$(cat /path/to/test-token)" \
  /path/to/venv/bin/python tests/e2e/admin_settings.py
```

It checks prerequisite and range errors, section navigation, configuration
reset, new-room policy snapshots, context markers without document edits and
responsive timeline labels. Visibility/focus changes are simulated because
headless Chromium keeps test pages visible. Offline/reconnect uses actual
browser network emulation. The test changes admin defaults and creates rooms.
Use only a disposable instance.

See [performance profiles](performance.md) for measurement runs.
