SHELL := /bin/sh
.DEFAULT_GOAL := help
NPM ?= npm
PYTHON ?= python3
e2e_targets := e2e-smoke e2e-collaboration e2e-execution e2e-http e2e-public e2e-classroom e2e
ifneq ($(filter $(e2e_targets) e2e-capacity,$(MAKECMDGOALS)),)
.NOTPARALLEL:
endif

.PHONY: help bootstrap doctor dev format format-check typecheck check-fast check test coverage test-compat $(e2e_targets) e2e-capacity build clean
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
		'e2e-smoke         Editor and run history' \
		'e2e-collaboration River over WS fallback and SSE (admin token required)' \
		'e2e-execution     Execution over WS and SSE' \
		'e2e-http          Polling presence and execution over HTTP' \
		'e2e-public        Smoke, collaboration and execution (admin token required)' \
		'e2e-classroom     Room Groups actions, lists, metadata and recovery (admin token required)' \
		'e2e               Full matrix including HTTP, authorship and rename (admin token required)' \
		'e2e-capacity      Capacity on separate instances with limits 1 and 2' \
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
e2e_smoke := editor history_run review_live
e2e_collaboration := river:ws-fallback river:sse
e2e_execution := execution:ws execution:sse
e2e_http := polling execution:http
e2e_authors := authors:ws authors:sse authors:http authors:ws-http
e2e_public := $(e2e_smoke) $(e2e_collaboration) $(e2e_execution)

e2e-smoke: scenarios = $(e2e_smoke)
e2e-collaboration: scenarios = $(e2e_collaboration)
e2e-execution: scenarios = $(e2e_execution)
e2e-http: scenarios = $(e2e_http)
e2e-public: scenarios = $(e2e_public)
e2e-classroom: scenarios = room_groups_ui group_reliability
e2e: scenarios = $(e2e_public) $(e2e_http) $(e2e_authors) rename room_groups_ui group_reliability

$(e2e_targets):
	@test -n "$$BASE_URL" || { printf '%s\n' 'Set BASE_URL for a disposable instance. Tests create and delete rooms.' >&2; exit 1; }; \
	unset e2e_admin_token MAKEFLAGS MAKEOVERRIDES MFLAGS; \
	e2e_admin_token=$${POTAMPAD_E2E_ADMIN_TOKEN:-}; unset POTAMPAD_E2E_ADMIN_TOKEN; \
	case '$(scenarios)' in *river:*|*room_groups_ui*|*group_reliability*) \
		test -n "$$e2e_admin_token" || { printf '%s\n' 'Set POTAMPAD_E2E_ADMIN_TOKEN for administration scenarios.' >&2; exit 1; } ;; \
	esac; \
	export PYTHONDONTWRITEBYTECODE=1; failed=0; \
	for scenario in $(scenarios); do \
		status=0; \
		printf '%s\n' "$$scenario"; \
		case "$$scenario" in \
		river:*) POTAMPAD_E2E_ADMIN_TOKEN="$$e2e_admin_token" POTAMPAD_E2E_TRANSPORT="$${scenario#*:}" $(PYTHON) tests/e2e/river.py || status=$$? ;; \
		room_groups_ui|group_reliability) POTAMPAD_E2E_ADMIN_TOKEN="$$e2e_admin_token" $(PYTHON) "tests/e2e/$$scenario.py" || status=$$? ;; \
		execution:*|authors:*) TRANSPORT="$${scenario#*:}" $(PYTHON) "tests/e2e/$${scenario%:*}.py" || status=$$? ;; \
		*) $(PYTHON) "tests/e2e/$$scenario.py" || status=$$? ;; \
		esac; \
		if test "$$status" -ne 0; then \
			printf '%s failed (exit %s)\n' "$$scenario" "$$status" >&2; failed=1; \
		fi; \
	done; \
	exit $$failed

e2e-capacity:
	@test -n "$$CAPACITY_LIMIT_1_URL" && test -n "$$CAPACITY_LIMIT_2_URL" && test "$$CAPACITY_LIMIT_1_URL" != "$$CAPACITY_LIMIT_2_URL" || { printf '%s\n' 'Set CAPACITY_LIMIT_1_URL and CAPACITY_LIMIT_2_URL to two disposable instances.' >&2; exit 1; }
	BASE_URL="$$CAPACITY_LIMIT_1_URL" PYTHONDONTWRITEBYTECODE=1 $(PYTHON) tests/e2e/capacity.py --limit 1
	BASE_URL="$$CAPACITY_LIMIT_2_URL" PYTHONDONTWRITEBYTECODE=1 $(PYTHON) tests/e2e/capacity.py --limit 2

build:
	$(NPM) run build
clean:
	rm -rf dist coverage
