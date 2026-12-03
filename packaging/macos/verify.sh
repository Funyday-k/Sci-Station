#!/bin/bash
# Validate a complete workstation bundle without starting it.
set -euo pipefail

if [[ $# -ne 1 || ! -d "$1" ]]; then
	printf 'Usage: %s /path/to/Sci-Station.app\n' "$0" >&2
	exit 2
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
source "$ROOT/../Tools/scripts/release-version.sh"
APP="$1"
PLIST="$APP/Contents/Info.plist"
EXECUTABLE="$APP/Contents/MacOS/sci-station"
IDENTIFIER=com.funyday.scistation.desktop

require_plist_string() {
	local actual
	actual="$(/usr/libexec/PlistBuddy -c "Print :$1" "$PLIST")"
	if [[ "$actual" != "$2" ]]; then
		printf 'Unexpected %s in the workstation bundle: %s (expected %s).\n' "$1" "$actual" "$2" >&2
		exit 1
	fi
}

/usr/bin/plutil -lint "$PLIST"
require_plist_string CFBundleIdentifier "$IDENTIFIER"
require_plist_string CFBundleName Sci-Station
require_plist_string CFBundleDisplayName Sci-Station
require_plist_string CFBundleExecutable sci-station
require_plist_string CFBundlePackageType APPL
require_plist_string CFBundleIconFile roundtable.icns
VERSION="$(cat "$ROOT/../VERSION")"
BUNDLE_VERSION="$(macos_bundle_version "$VERSION")"
require_plist_string CFBundleShortVersionString "$BUNDLE_VERSION"
if [[ "$VERSION" != "$BUNDLE_VERSION" ]] || /usr/libexec/PlistBuddy -c 'Print :CFBundleGetInfoString' "$PLIST" >/dev/null 2>&1; then
	require_plist_string CFBundleGetInfoString "Sci-Station $VERSION"
fi
BUILD_NUMBER="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$PLIST")"
EXPECTED_BUILD_NUMBER="${SCI_STATION_BUILD_NUMBER-$(cat "$ROOT/../BUILD_NUMBER")}"
if [[ ! "$BUILD_NUMBER" =~ ^[1-9][0-9]*$ || ( -n "$EXPECTED_BUILD_NUMBER" && "$BUILD_NUMBER" != "$EXPECTED_BUILD_NUMBER" ) ]]; then
	printf 'Unexpected workstation build number: %s.\n' "$BUILD_NUMBER" >&2
	exit 1
fi

if [[ ! -x "$EXECUTABLE" || "$(/usr/bin/lipo -archs "$EXECUTABLE")" != arm64 ]]; then
	printf 'Expected a single Apple Silicon workstation executable.\n' >&2
	exit 1
fi
"$ROOT/../Tools/scripts/verify-macos-deployment-target.sh" "$APP"

cmp "$ROOT/macos/roundtable.icns" "$APP/Contents/Resources/roundtable.icns"
cmp "$ROOT/magpie/sci-station.agent.js" "$APP/Contents/Resources/sci-station.agent.js"
cmp "$ROOT/../LICENSE" "$APP/Contents/Resources/LICENSE.txt"
python3 - "$ROOT/.." <<'PY'
from pathlib import Path
import sys

root = Path(sys.argv[1])
pinned = (root / "packaging/magpie/LICENSE").read_bytes()
if not pinned or pinned not in (root / "LICENSE").read_bytes():
    raise SystemExit("Root LICENSE does not contain the complete pinned Magpie license.")
PY
printf '%s\n' 'Info.plist' 'MacOS/sci-station' 'PkgInfo' 'Resources/LICENSE.txt' 'Resources/roundtable.icns' \
	'Resources/sci-station.agent.js' '_CodeSignature/CodeResources' |
	LC_ALL=C sort | diff -u - <(cd "$APP/Contents" && find . ! -type d -print | sed 's|^\./||' | LC_ALL=C sort)

/usr/bin/codesign --verify --deep --strict -R="identifier \"$IDENTIFIER\"" "$APP"
SIGNATURE="$(/usr/bin/codesign --display --verbose=4 "$APP" 2>&1)"
if ! grep -qx 'Signature=adhoc' <<<"$SIGNATURE" || ! grep -q '^CodeDirectory .*flags=.*(.*runtime' <<<"$SIGNATURE"; then
	printf 'Expected an ad-hoc signature with hardened runtime.\n' >&2
	exit 1
fi
ENTITLEMENTS="$(/usr/bin/codesign --display --entitlements - "$APP" 2>/dev/null)"
if [[ -n "$ENTITLEMENTS" ]]; then
	printf 'Unexpected signing entitlements in the workstation candidate.\n' >&2
	exit 1
fi
printf 'Verified %s\n' "$APP"
