# Capture the three core components and the optional prerelease suffix.
RELEASE_VERSION_CORE='(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)'
RELEASE_VERSION_SUFFIX='(-beta(\.[1-9][0-9]*)?|-rc\.[1-9][0-9]*)?'
RELEASE_VERSION_PATTERN="^${RELEASE_VERSION_CORE}${RELEASE_VERSION_SUFFIX}$"
RELEASE_TAG_PATTERN="^v${RELEASE_VERSION_CORE}${RELEASE_VERSION_SUFFIX}$"

macos_bundle_version() {
  if [[ ! "$1" =~ $RELEASE_VERSION_PATTERN ]]; then
    printf 'Expected VERSION in MAJOR.MINOR.PATCH form with optional -beta, -beta.N or -rc.N suffix.\n' >&2
    return 1
  fi
  printf '%s\n' "${1%%-*}"
}
