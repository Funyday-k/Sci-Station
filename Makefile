GO ?= go
PNPM ?= $(shell command -v pnpm >/dev/null 2>&1 && echo pnpm || echo "npx --yes pnpm@11.1.3")
APP_OUTPUT ?= $(CURDIR)/build/Sci-Station.app
export APP_OUTPUT

.PHONY: frontend frontend-check app verify run headless test check test-ci test-smoke test-browser
frontend:
	@if [ ! -d frontend/node_modules ]; then $(PNPM) --dir frontend install --frozen-lockfile; fi
	rm -rf web/app/assets web/app/index.html web/app/manifest.json
	$(PNPM) --dir frontend run build

frontend-check:
	@if [ ! -d frontend/node_modules ]; then $(PNPM) --dir frontend install --frozen-lockfile; fi
	$(PNPM) --dir frontend run typecheck
	$(PNPM) --dir frontend run test
	rm -rf web/app/assets web/app/index.html web/app/manifest.json
	$(PNPM) --dir frontend run build

app: frontend
	GO="$(GO)" ./packaging/macos/build.sh

verify:
	./packaging/macos/verify.sh "$$APP_OUTPUT"

run: app
	/usr/bin/open "$$APP_OUTPUT"

headless: frontend
	mkdir -p build/bin
	$(GO) build -tags nogui -trimpath -o build/bin/sci-station-server ./cmd/sci-station

test: frontend-check
	$(GO) test -tags nogui ./...
	node --test tests/unit/*.test.cjs

check:
	Tools/scripts/check-repository-hygiene.sh
	python3 Tools/scripts/check-docs-hygiene.py
	python3 Tools/scripts/check-version-consistency.py
	python3 Tools/scripts/check-frontend-metrics.py
	Tools/scripts/check-js-types.sh
	python3 -m unittest discover -s Tools/tests -v
	for script in Tools/scripts/*.sh packaging/macos/*.sh; do bash -n "$$script"; done
	Tools/scripts/test-release-build-number.sh

test-ci: check frontend-check
	@unformatted="$$(git ls-files -z '*.go' | xargs -0 gofmt -l)"; \
	if [ -n "$$unformatted" ]; then printf 'Run gofmt on:\n%s\n' "$$unformatted" >&2; exit 1; fi
	$(GO) vet -tags nogui ./...
	@cov="$$(mktemp "$${TMPDIR:-/tmp}/sci-station-coverage.XXXXXX.out")"; \
	trap 'rm -f "$$cov"' EXIT; \
	$(GO) test -race -tags nogui -coverprofile="$$cov" ./... && \
	Tools/scripts/check-go-coverage.sh "$$cov"
	node --test tests/unit/*.test.cjs

test-smoke: app
	node tests/smoke/macos/scientific-markdown-wkwebview-smoke.cjs
	python3 tests/smoke/macos/macos-close-smoke.py "$$APP_OUTPUT"
	node tests/smoke/macos/workstation-storage-smoke.cjs "$$APP_OUTPUT"
	node tests/smoke/macos/workstation-workflow-smoke.cjs --native "$$APP_OUTPUT"
	node tests/smoke/macos/workstation-workbench-smoke.cjs "$$APP_OUTPUT" "$${TMPDIR:-/tmp}/sci-station-workbench-ui"
	node tests/smoke/macos/workstation-native-menu-smoke.cjs "$$APP_OUTPUT"

test-browser:
	GO="$(GO)" Tools/scripts/run-browser-smokes.sh
