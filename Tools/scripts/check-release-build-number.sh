#!/usr/bin/env bash
# Reject builds that do not advance past prior release tags.
set -euo pipefail

ROOT_DIR="${SCI_STATION_RELEASE_REPOSITORY:-$(cd "$(dirname "$0")/../.." && pwd)}"
source "$(dirname "$0")/release-version.sh"
LEGACY_PROJECT_FILE="Sci-Station.xcodeproj/project.pbxproj"
export LC_ALL=C
CURRENT_TAG="${1:-${SCI_STATION_RELEASE_TAG:-}}"
CURRENT_BUILD_NUMBER="${2:-${SCI_STATION_BUILD_NUMBER:-}}"

fail() {
  echo "Release build-number gate failed: $*" >&2
  exit 1
}

if [[ ! "$CURRENT_TAG" =~ $RELEASE_TAG_PATTERN ]]; then
  fail "expected a release tag such as v0.2.0 or v0.2.0-beta, got '${CURRENT_TAG:-<empty>}'."
fi
current_major="${BASH_REMATCH[1]}"
current_minor="${BASH_REMATCH[2]}"
current_patch="${BASH_REMATCH[3]}"
current_suffix="${BASH_REMATCH[4]:-}"
if [[ ! "$CURRENT_BUILD_NUMBER" =~ ^[1-9][0-9]*$ ]]; then
  fail "CFBundleVersion must be a positive decimal integer, got '${CURRENT_BUILD_NUMBER:-<empty>}'."
fi
if ! git -C "$ROOT_DIR" rev-parse --git-dir >/dev/null 2>&1; then
  fail "$ROOT_DIR is not a Git repository."
fi

current_commit="$(git -C "$ROOT_DIR" rev-parse --verify "refs/tags/$CURRENT_TAG^{commit}" 2>/dev/null \
  || git -C "$ROOT_DIR" rev-parse --verify HEAD)"

number_is_less() {
  local left="$1" right="$2"
  if (( ${#left} != ${#right} )); then
    (( ${#left} < ${#right} ))
  else
    [[ "$left" < "$right" ]]
  fi
}

is_less_than_current() {
  local major="$1"
  local minor="$2"
  local patch="$3"
  local suffix="$4"

  if [[ "$major" != "$current_major" ]]; then
    number_is_less "$major" "$current_major"
  elif [[ "$minor" != "$current_minor" ]]; then
    number_is_less "$minor" "$current_minor"
  elif [[ "$patch" != "$current_patch" ]]; then
    number_is_less "$patch" "$current_patch"
  elif [[ -z "$suffix" || -z "$current_suffix" ]]; then
    [[ -n "$suffix" && -z "$current_suffix" ]]
  elif [[ "${suffix%%.*}" != "${current_suffix%%.*}" ]]; then
    [[ "$suffix" == -beta* ]]
  elif [[ "$suffix" == -beta || "$current_suffix" == -beta ]]; then
    [[ "$suffix" == -beta && "$current_suffix" != -beta ]]
  else
    number_is_less "${suffix#*.}" "${current_suffix#*.}"
  fi
}

read_build_number() {
  local tag="$1" tag_ref="refs/tags/$1"
  local build_number project build_numbers build_count

  if git -C "$ROOT_DIR" cat-file -e "$tag_ref:BUILD_NUMBER" 2>/dev/null; then
    build_number="$(git -C "$ROOT_DIR" show "$tag_ref:BUILD_NUMBER")"
  else
    # Tags published before the desktop cutover store the number in the Xcode project.
    if ! project="$(git -C "$ROOT_DIR" show "$tag_ref:$LEGACY_PROJECT_FILE" 2>/dev/null)"; then
      fail "unable to read BUILD_NUMBER or $LEGACY_PROJECT_FILE from prior release $tag."
    fi
    build_numbers="$(
      printf '%s\n' "$project" \
        | awk -F= '/CURRENT_PROJECT_VERSION[[:space:]]*=/{value=$2; sub(/;.*/, "", value); gsub(/[[:space:]]/, "", value); if (value != "") print value}' \
        | sort -u
    )"
    build_count="$(printf '%s\n' "$build_numbers" | sed '/^$/d' | wc -l | tr -d ' ')"
    if [[ "$build_count" != "1" ]]; then
      fail "expected one CURRENT_PROJECT_VERSION in $tag, found $build_count distinct values."
    fi
    build_number="$build_numbers"
  fi
  if [[ ! "$build_number" =~ ^[1-9][0-9]*$ ]]; then
    fail "prior release $tag has invalid CFBundleVersion '$build_number'."
  fi
  printf '%s\n' "$build_number"
}

previous_tag=""
previous_build_number=0
while IFS= read -r candidate_tag; do
  if [[ "$candidate_tag" == "$CURRENT_TAG" || ! "$candidate_tag" =~ $RELEASE_TAG_PATTERN ]]; then
    continue
  fi
  candidate_commit="$(git -C "$ROOT_DIR" rev-parse --verify "refs/tags/$candidate_tag^{commit}")"
  if [[ "$candidate_commit" != "$current_commit" ]] \
    && git -C "$ROOT_DIR" merge-base --is-ancestor "$current_commit" "$candidate_commit"; then
    continue
  fi
  # Also honor release tags already in this commit's ancestry, even when a new
  # release series uses a lower version number than a historical preview.
  if is_less_than_current "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" "${BASH_REMATCH[4]:-}" \
    || git -C "$ROOT_DIR" merge-base --is-ancestor "$candidate_commit" "$current_commit"; then
    candidate_build_number="$(read_build_number "$candidate_tag")"
    if number_is_less "$previous_build_number" "$candidate_build_number"; then
      previous_tag="$candidate_tag"
      previous_build_number="$candidate_build_number"
    fi
  fi
done < <(git -C "$ROOT_DIR" tag --list --sort=-version:refname 'v*')

if [[ -z "$previous_tag" ]]; then
  echo "No prior release tag precedes $CURRENT_TAG; allowing initial public release build $CURRENT_BUILD_NUMBER."
  exit 0
fi

if ! number_is_less "$previous_build_number" "$CURRENT_BUILD_NUMBER"; then
  fail "$CURRENT_TAG build $CURRENT_BUILD_NUMBER must be greater than $previous_tag build $previous_build_number."
fi

echo "$CURRENT_TAG build $CURRENT_BUILD_NUMBER is greater than $previous_tag build $previous_build_number."
