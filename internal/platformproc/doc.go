// Package platformproc supervises CLI driver processes for the desktop root.
//
// Other packages, including the application root, share this contract instead
// of setting process-group or job fields themselves. Commands must be created
// with exec.CommandContext because Configure installs Cancel:
//
//	cmd := exec.CommandContext(ctx, executable, args...)
//	cmd.Dir = projectDir
//	cmd.Env = append([]string{"PATH=" + platformproc.ToolPath()}, platformproc.SessionEnv()...)
//	if err := platformproc.Start(cmd); err != nil {
//		return err
//	}
//	defer platformproc.Cancel(cmd)
//
// Start configures the command, starts it, and binds it to this controller.
// A manual cmd.Start must be followed by Bind before the child can spawn.
// Cancel on an unconfigured command fails closed and does not signal it.
//
// Darwin keeps the existing process-group SIGKILL behavior. Windows assigns
// the started process handle to a job and terminates that job only when the
// handle still belongs to the process this controller started. A reused PID
// is not signaled. ExclusiveFile rejects an edit target that is not a single
// regular directory entry, so an in-place CLI write cannot change another name.
//
// ToolPath and SessionEnv are the sanitized execution environment. They do
// not copy the workstation PATH or any secret variable.
package platformproc

import (
	"errors"
	"os/exec"
	"time"
)

// ErrNotOwned means the command is not a process this controller started.
// Callers must not signal a process after this error.
var ErrNotOwned = errors.New("cli process is not owned by this session")

// Configurer is the small supervision surface the desktop root can hold or mock.
// Configure is idempotent and must run before Start. Bind records ownership of
// the live process. Owned is false when that ownership cannot be proven.
// Cancel stops the supervised tree, or returns ErrNotOwned and does not signal.
type Configurer interface {
	Configure(*exec.Cmd)
	Bind(*exec.Cmd) error
	Owned(*exec.Cmd) bool
	Cancel(*exec.Cmd) error
}

// Default is the platform implementation. It is safe for concurrent commands.
func Default() Configurer { return platform{} }

// Configure installs supervision on cmd. A later Start or Bind uses it.
func Configure(cmd *exec.Cmd) { Default().Configure(cmd) }

// Bind records the live process. Windows also places it in its job.
func Bind(cmd *exec.Cmd) error { return Default().Bind(cmd) }

// Owned reports whether cmd still refers to the supervised process.
func Owned(cmd *exec.Cmd) bool {
	if cmd == nil || cmd.Process == nil {
		return false
	}
	return Default().Owned(cmd)
}

// Cancel stops a supervised process tree. It fails closed when ownership is
// not established, and on Windows when the live PID is no longer that process.
func Cancel(cmd *exec.Cmd) error { return Default().Cancel(cmd) }

// Start configures cmd, starts it, and binds ownership before returning.
func Start(cmd *exec.Cmd) error {
	if cmd == nil {
		return ErrNotOwned
	}
	Configure(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	if err := Bind(cmd); err != nil {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
			_, _ = cmd.Process.Wait()
		}
		release(cmd)
		return err
	}
	return nil
}

// Run starts cmd and waits for it. Leftover Windows job members are closed
// after the leader exits. Darwin does not add a second signal on success.
func Run(cmd *exec.Cmd) error {
	if err := Start(cmd); err != nil {
		return err
	}
	err := cmd.Wait()
	release(cmd)
	return err
}

func prepare(cmd *exec.Cmd) {
	if cmd.WaitDelay == 0 {
		cmd.WaitDelay = time.Second
	}
}
