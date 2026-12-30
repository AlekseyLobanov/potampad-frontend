# Measuring editor performance

Prepare the [browser test environment](testing.md#browser-tests), activate
its virtual environment and use a clean adjacent `../potampad` server checkout.
Run commands from `potampad-frontend/` after `npm ci`. Use a fresh disposable
instance for each run. Keep both revisions, the browser, hardware, dataset
and network conditions in your comparison record.

```sh
python scripts/ci-e2e.py perf-smoke --backend-source ../potampad --embedded
python scripts/ci-e2e.py perf-full --backend-source ../potampad --embedded
```

On an existing disposable embedded production instance, set `BASE_URL` and run
`make perf-smoke` or `make perf-full` with the same Python environment. The smoke
suite measures sequential and scheduled keyboard input in short and large
documents, Run latency for Python/Go, and gzip bytes of initial JS/CSS requests.
The full suite also measures history UI and synchronization for 2/5 clients over
WS/SSE/HTTP at configured edit-path delays of 50/500/1500 ms. Compare equivalent
profiles with fresh data and a fixed browser/environment. Double rAF is a
scheduling observation. It does not measure paint or INP. History uses real
revisions and a synthetic one-hour chart fixture. Sync delays are injected in
the browser transport paths, not measured network RTT. The local Run p95 budget
remains 100 ms. For additional controls use `editor_perf.py --delay-ms 60`,
`EXECUTION_TEST_DELAY_MS=150 execution_perf.py`, `sync_perf.py --drop-sample`.
Performance commands emit JSON samples and require verified results. Raw samples
should stay outside Git. These commands are separate from CI and `make check`.
