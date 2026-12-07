#!/usr/bin/env bash
# Run standalone Playwright browser smoke scripts against one freshly built headless binary.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

ALL_SMOKES=(
  tests/context-rail-browser-smoke.cjs
  tests/global-tasks-browser-smoke.cjs
  tests/lab-composer-browser-smoke.cjs
  tests/paper-intake-browser-smoke.cjs
  tests/paper-question-browser-smoke.cjs
  tests/roundtable-project-scope-browser-smoke.cjs
  tests/wiki-paper-source-browser-smoke.cjs
  tests/workbench-actions-browser-smoke.cjs
  tests/workbench-appearance-browser-smoke.cjs
)

if ! node -e 'require("playwright")' >/dev/null 2>&1; then
  printf 'Playwright is not resolvable by Node. Install Playwright or set NODE_PATH to a directory containing playwright.\n' >&2
  exit 2
fi

SMOKES=()
if [[ $# -eq 0 ]]; then
  SMOKES=("${ALL_SMOKES[@]}")
else
  for arg in "$@"; do
    if [[ -f "$arg" ]]; then
      SMOKES+=("$arg")
    elif [[ -f "tests/${arg}-browser-smoke.cjs" ]]; then
      SMOKES+=("tests/${arg}-browser-smoke.cjs")
    else
      printf 'Unknown browser smoke: %s\n' "$arg" >&2
      exit 2
    fi
  done
fi

TMP_DIR=""
cleanup() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

BIN="${SCI_STATION_SMOKE_BIN:-}"
if [[ -z "$BIN" ]]; then
  TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/sci-browser-smokes.XXXXXX")"
  BIN="$TMP_DIR/sci-station"
  "${GO:-go}" build -tags nogui -trimpath -o "$BIN" ./cmd/sci-station
fi

passed=0
for smoke in "${SMOKES[@]}"; do
  printf '==> %s\n' "$smoke"
  node "$smoke" "$BIN"
  passed=$((passed + 1))
done
printf 'Passed %d/%d standalone browser smokes.\n' "$passed" "${#SMOKES[@]}"
