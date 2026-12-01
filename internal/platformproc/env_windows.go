//go:build windows

package platformproc

import (
	"os"
	"path/filepath"
)

// ToolPath is the explicit system search path for a supervised CLI.
// The workstation PATH is not inherited.
func ToolPath() string {
	root := os.Getenv("SystemRoot")
	if root == "" {
		root = `C:\Windows`
	}
	return filepath.Join(root, "System32") + string(os.PathListSeparator) + root
}

// SessionEnv copies only the Windows profile variables a CLI needs to locate
// its own user configuration. PATH and secret variables are omitted. HOME is
// set from USERPROFILE when the process does not already have HOME, because
// the supported CLIs look there for their login.
func SessionEnv() []string {
	var env []string
	for _, key := range []string{"USERPROFILE", "HOMEDRIVE", "HOMEPATH", "USERNAME", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "SystemRoot", "COMSPEC", "PATHEXT", "HOME", "LANG"} {
		if value := os.Getenv(key); value != "" {
			env = append(env, key+"="+value)
		}
	}
	if os.Getenv("HOME") == "" {
		if profile := os.Getenv("USERPROFILE"); profile != "" {
			env = append(env, "HOME="+profile)
		}
	}
	return env
}
