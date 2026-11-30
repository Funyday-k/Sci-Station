//go:build unix

package workspace

import (
	"context"
	"errors"
	"os/exec"
	"syscall"
	"time"
)

func runMinimalDiff(ctx context.Context, dir, path, oldFile, newFile string) (string, error) {
	// /usr/bin/diff is built into macOS; it is unrelated to Xcode's Git shim.
	// -d requests a minimal edit script; -a retains all text/EOF distinctions.
	cmd := exec.CommandContext(ctx, "/usr/bin/diff", "-a", "-d", "-U", "3", "-L", "a/"+path, "-L", "b/"+path, oldFile, newFile)
	cmd.Dir = dir
	cmd.Env = []string{"LC_ALL=C", "LANG=C", "PATH=/usr/bin:/bin"}
	// Own process group so cancellation can signal the diff and any child it
	// starts. CommandContext's default kill reaches only the direct process.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = 500 * time.Millisecond
	var output diffOutput
	cmd.Stdout = &output
	err := cmd.Run()
	if output.overflow {
		return "", errMinimalDiffOverflow
	}
	var status *exec.ExitError
	if err != nil && (!errors.As(err, &status) || status.ExitCode() != 1) {
		return "", errors.New("the system line diff is unavailable or failed; the project file was not written")
	}
	return output.String(), nil
}
