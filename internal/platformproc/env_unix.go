//go:build unix

package platformproc

import (
	"os"
	"path/filepath"
	"strings"
)

// ToolPath is the explicit search path for a supervised CLI. It is not the
// workstation process PATH.
func ToolPath() string {
	return "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin"
}

// ToolPathFor returns the constrained search path for a supervised executable,
// adding the owning Node version-manager bin directory when the executable
// resolves inside a recognized user-local Node installation.
func ToolPathFor(executable string) string {
	base := ToolPath()
	resolved := executable
	if realPath, err := filepath.EvalSymlinks(executable); err == nil {
		resolved = realPath
	}
	needle := "/lib/node_modules/"
	prefix, _, insideNode := strings.Cut(resolved, needle)
	if !insideNode {
		return base
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return base
	}
	if realHome, err := filepath.EvalSymlinks(home); err == nil {
		home = realHome
	}
	for _, pattern := range []string{
		".nvm/versions/node/*",
		".fnm/node-versions/*/installation",
		"Library/Application Support/fnm/node-versions/*/installation",
		".local/share/fnm/node-versions/*/installation",
		".local/share/mise/installs/node/*",
	} {
		if ok, _ := filepath.Match(filepath.Join(home, pattern), prefix); ok {
			return filepath.Join(prefix, "bin") + string(os.PathListSeparator) + base
		}
	}
	return base
}

// SessionEnv copies only identity variables a CLI may use to find its own
// login and temporary directory. Secret and provider variables are omitted.
func SessionEnv() []string {
	var env []string
	for _, key := range []string{"HOME", "TMPDIR", "USER", "LOGNAME", "LANG"} {
		if value := os.Getenv(key); value != "" {
			env = append(env, key+"="+value)
		}
	}
	return env
}
