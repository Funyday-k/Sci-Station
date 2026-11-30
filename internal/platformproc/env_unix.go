//go:build unix

package platformproc

import "os"

// ToolPath is the explicit search path for a supervised CLI. It is not the
// workstation process PATH.
func ToolPath() string {
	return "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin"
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
