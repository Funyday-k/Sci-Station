#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
args=(--project jsconfig.json --noEmit)
if [[ -n "${TSC:-}" ]]; then
  exec "$TSC" "${args[@]}"
fi
if command -v tsc >/dev/null; then
  exec tsc "${args[@]}"
fi
for compiler in "$HOME"/.npm/_npx/*/node_modules/.bin/tsc; do
  if [[ -x "$compiler" ]]; then
    exec "$compiler" "${args[@]}"
  fi
done
exec npx --yes -p typescript@5.8.3 tsc "${args[@]}"
