# Running code in the browser

When room policy permits, a reviewer can enable **Code execution** under
**Room actions**. The browser prepares the selected runtime, requests run
permission and connects output to a revision. The first run may include a
runtime download. Syntax highlighting alone does not imply execution support.

## Python

The [Python profile inventory](../runtime/python/README.md) lists the pinned
Pyodide build, Python version, wheel checks and notices. Choose `python-base`
for the standard profile, `python-numpy` for NumPy or `python-ml` for the
scientific stack. The assigned manifest identifies the exact runtime. A
missing profile should surface as unavailable. Preserve the generated runtime
directory and license notices when distributing an embedded build.

## Test with Vite

A Vite build alone cannot populate an API-only server's runtime registry.
Use the [development configuration](../README.md#development) and stop the
old server first. From a fresh frontend checkout with dependencies installed,
prepare both sides before running Vite. Start with no existing `internal/webui/dist`
in the server checkout to avoid mixing assets.

```sh
(
  set -eu
  test ! -e ../potampad/internal/webui/dist
  npm run build
  cp -R dist ../potampad/internal/webui/dist
  cd ../potampad
  make build BUILD_TAGS=potampad_web
  ./bin/potampad migrate up --config config.toml
  ./bin/potampad serve --config config.toml
)
```

In another terminal run `npm run dev -- --host 127.0.0.1` in the frontend.
Open [capabilities](http://localhost:5173/api/v1/capabilities) and inspect
`runtime_profiles` before testing Run. Rebuild the embedded bundle when the
runtime artifacts change. The [browser test launcher](testing.md#browser-tests)
prepares a clean pair automatically for each test instance.

## Go execution in the browser

The **Run** command evaluates one `package main` file with `func main()` using Yaegi 0.16.3
and WebAssembly in an isolated, disposable worker. Input is immediately EOF.
The interpreter exposes the following exact standard-library import paths.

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
`maps.Clone` and `slices.Sort` currently fail. A runtime workaround handles
receive assignments to existing variables in `select` statements. More complex receive destinations and labelled control
flow can encounter Yaegi limitations. Filesystem, network, OS and module
imports are unavailable. An unsupported import reports its source position.
