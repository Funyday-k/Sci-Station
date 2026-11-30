# Supported versions are MAJOR.MINOR.PATCH and MAJOR.MINOR.PATCH-beta.
RELEASE_VERSION_CORE='(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)'
RELEASE_VERSION_PATTERN="^${RELEASE_VERSION_CORE}(-beta)?$"
RELEASE_TAG_PATTERN="^v${RELEASE_VERSION_CORE}(-beta)?$"

macos_bundle_version() {
  if [[ ! "$1" =~ $RELEASE_VERSION_PATTERN ]]; then
    printf 'Expected VERSION in MAJOR.MINOR.PATCH or MAJOR.MINOR.PATCH-beta form.\n' >&2
    return 1
  fi
  printf '%s\n' "${1%-beta}"
}
