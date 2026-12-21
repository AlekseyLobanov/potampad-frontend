SHELL := /bin/sh
.DEFAULT_GOAL := help
NPM ?= npm
PYTHON ?= python3
.PHONY: help bootstrap doctor dev format format-check typecheck check-fast check test coverage test-compat e2e build clean
help:
	@printf '%s\n' \
		'bootstrap     Install locked dependencies' \
		'doctor        Check Node, npm and the Go runtime toolchain' \
		'dev           Run Vite' \
		'format        Format source' \
		'format-check  Check formatting' \
		'typecheck     Run Svelte and TypeScript diagnostics' \
		'test          Run Vitest' \
		'coverage      Run Vitest with coverage gates and LCOV' \
		'check-fast    Check formatting, types and unit tests' \
		'check         Check formatting, types, coverage and production build' \
		'test-compat   Compare CodeMirror with the executable at SYNC_PROBE' \
		'e2e           Create and delete test rooms on a disposable BASE_URL (admin token required)' \
		'build         Build the production bundle' \
		'clean         Remove the bundle and coverage reports'
bootstrap:
	$(NPM) ci
doctor:
	@node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || (major === 22 && minor < 12)) { console.error("Node.js >=22.12 is required"); process.exit(1); } console.log(process.version);'
	$(NPM) --version
	go -C runtime/yaegi list -mod=readonly -m
	go -C runtime/yaegi version
dev:
	$(NPM) run dev
format:
	$(NPM) run format
format-check:
	$(NPM) run format:check
typecheck:
	$(NPM) run check
check-fast: format-check typecheck test
check: format-check typecheck coverage
	$(MAKE) build
test:
	$(NPM) test
coverage:
	$(NPM) run coverage
test-compat:
	@case "$${SYNC_PROBE:-}" in /*) ;; *) printf '%s\n' 'Set SYNC_PROBE to the absolute path of an executable syncprobe.' >&2; exit 1 ;; esac
	@test -f "$$SYNC_PROBE" && test -x "$$SYNC_PROBE" || { printf '%s\n' 'SYNC_PROBE must be an executable file.' >&2; exit 1; }
	$(NPM) test -- src/lib/sync/simulation.test.ts
e2e:
	@test -n "$$BASE_URL" && test -n "$$POTAMPAD_E2E_ADMIN_TOKEN" || { printf '%s\n' 'Set BASE_URL and POTAMPAD_E2E_ADMIN_TOKEN for a disposable instance. Tests create and delete rooms.' >&2; exit 1; }
	@export PYTHONDONTWRITEBYTECODE=1; failed=0; \
	$(PYTHON) tests/e2e/editor.py || failed=1; \
	for transport in ws-fallback sse; do \
		printf 'River (%s)\n' "$$transport"; \
		POTAMPAD_E2E_TRANSPORT="$$transport" $(PYTHON) tests/e2e/river.py || failed=1; \
	done; \
	$(PYTHON) tests/e2e/history_run.py || failed=1; \
	for transport in ws sse http; do \
		printf 'Execution (%s)\n' "$$transport"; \
		TRANSPORT="$$transport" $(PYTHON) tests/e2e/execution.py || failed=1; \
	done; \
	$(PYTHON) tests/e2e/polling.py || failed=1; \
	exit $$failed
build:
	$(NPM) run build
clean:
	rm -rf dist coverage
