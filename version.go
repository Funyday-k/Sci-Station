package scistation

import (
	_ "embed"
	"strings"
)

//go:embed VERSION
var version string

//go:embed BUILD_NUMBER
var buildNumber string

// BuildInfo returns the version and build number embedded at compile time.
func BuildInfo() (versionName, build string) {
	return strings.TrimSpace(version), strings.TrimSpace(buildNumber)
}
