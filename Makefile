SHELL := /bin/sh
.DEFAULT_GOAL := help
NPM ?= npm
.PHONY: help bootstrap dev format check test build clean
help:
	@printf '%s\n' 'bootstrap Install locked dependencies (or create initial package-lock.json)' 'dev Run Vite' 'format Format source' 'check Typecheck, tests and build' 'build Production bundle'
bootstrap:
	@if test -f package-lock.json; then $(NPM) ci; else $(NPM) install; fi
dev:
	$(NPM) run dev
format:
	$(NPM) run format
check:
	$(NPM) run check
	$(NPM) test
	$(NPM) run build
test:
	$(NPM) test
build:
	$(NPM) run build
clean:
	rm -rf dist coverage
