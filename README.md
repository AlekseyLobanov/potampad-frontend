# PotamPad web editor

[![CI](https://github.com/AlekseyLobanov/potampad-frontend/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/AlekseyLobanov/potampad-frontend/actions/workflows/ci.yml)
[![Coverage Status](https://coveralls.io/repos/github/AlekseyLobanov/potampad-frontend/badge.svg?branch=master)](https://coveralls.io/github/AlekseyLobanov/potampad-frontend?branch=master)
[![License](https://img.shields.io/badge/license-AGPL--3.0--only-blue)](LICENSE)

This is the Svelte 5, TypeScript and CodeMirror 6 editor for
[PotamPad](https://github.com/AlekseyLobanov/potampad). Participants edit
together and see live cursors. Reviewers can inspect earlier revisions without
interrupting a session. Teachers can follow a class and adjust room deadlines
from the group overview.

**Installing PotamPad?** Follow the [Docker Compose quick start](https://github.com/AlekseyLobanov/potampad#quick-start-with-docker-compose).
The published image already includes the editor. Each [product release](https://github.com/AlekseyLobanov/potampad/releases)
pins the editor revision in `frontend.lock` at the corresponding server tag.

## Portable history

Open exported history JSON files locally or download the standalone viewer for offline review. See [history viewer](docs/history-viewer.md).

## Development

See the [UI language guide](docs/ui-language.md) for product terms and interface copy.

For fast UI changes, use an API-only server and Vite. Install Git, Go 1.27.5,
GNU Make and Node.js 22.12+ with npm. Clone the repositories side by side.

```sh
git clone https://github.com/AlekseyLobanov/potampad.git
git clone https://github.com/AlekseyLobanov/potampad-frontend.git
```

In the first terminal, start a fresh SQLite server. Set the public URL to the
Vite origin so the browser passes the server's origin check. Use a fresh
checkout because the command writes `config.toml`.

```sh
cd potampad
sed -e 's/0.0.0.0:8080/127.0.0.1:8080/' -e 's/localhost:8080/localhost:5173/' config.example.toml > config.toml
make build
./bin/potampad migrate up --config config.toml
./bin/potampad serve --config config.toml
```

In a second terminal, start from the same parent directory.

```sh
cd potampad-frontend
npm ci
npm run dev -- --host 127.0.0.1
```

Open [localhost:5173](http://localhost:5173). Vite proxies `/api`, including
WebSockets, and `/healthz` to `http://127.0.0.1:8080`. Set `POTAMPAD_BACKEND_URL`
before starting Vite to change the upstream. Keep the public URL aligned with
the browser origin.

**Working on Run or classroom profiles?** This API-only build has an empty
runtime catalog. Use the [embedded test setup](docs/testing.md#browser-tests)
to build matching runtime assets and a disposable server, or follow the
[interactive build instructions](docs/execution.md#test-with-vite).

## Checks and builds

- `make doctor` checks the toolchain. `make bootstrap` installs locked dependencies.
- `make check-fast` runs formatting checks, Svelte diagnostics and unit tests.
- `make check` adds coverage gates and a production build in `dist/`.

See [testing](docs/testing.md) for compatibility and browser checks,
[performance](docs/performance.md) for measurements and [execution](docs/execution.md)
for Python and Go limitations.

## Contributing and support

Start with the [source map](docs/architecture.md). Report
[editor issues](https://github.com/AlekseyLobanov/potampad-frontend/issues)
here. Use the [main tracker](https://github.com/AlekseyLobanov/potampad/issues)
for deployment, protocol and storage issues. Include your browser version and
the product version or both revisions. Omit room links, content and credentials.

## License

[GNU AGPL v3.0 only](LICENSE) · [Editor fonts](public/fonts/README.md) · [Python runtime notices](runtime/python/README.md)
