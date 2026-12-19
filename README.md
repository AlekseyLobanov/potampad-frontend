# PotamPad frontend

Public Svelte 5 / TypeScript / Vite frontend. CodeMirror 6 is used for the
local editor preview. Home and room pages are scaffold layouts only. No
participant/reviewer authentication or collaborative state exists yet.

```sh
make bootstrap  # first time generates package-lock.json; review and commit
make dev        # http://localhost:5173; proxies /api to localhost:8080
make check
```

The API base is same-origin; set `POTAMPAD_BACKEND_URL` for the Vite development
proxy if necessary. Build with `make build`; the workspace bundles `dist/`
into the Go backend. No dependency on private workspace paths.

A first M0 test exercises `@codemirror/collab` primitives. Planned dependencies:
`@codemirror/merge`, language-data,
uPlot and Lucide. Add them with the relevant feature. No simulated online
users, successful saves or reviewer rights are shown. The history panel is
only a disabled layout preview. Product defaults must be fetched from the API.

The dependency lockfile is not yet resolved; no registry access was available
when scaffolding. Public distribution requires an explicit license decision.
