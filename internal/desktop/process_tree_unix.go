//go:build unix

package desktop

import (
	"errors"
	"os/exec"
	"syscall"
)

func prepareCommandTree(cmd *exec.Cmd) error {
	if cmd == nil {
		return errors.New("process not started")
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return stopCommandTree(cmd, false) }
	if cmd.WaitDelay == 0 {
		cmd.WaitDelay = commandTreeWait
	}
	return nil
}

func bindCommandTree(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return errors.New("process not started")
	}
	return nil
}

func stopCommandTree(cmd *exec.Cmd, graceful bool) error {
	if cmd == nil || cmd.Process == nil {
		return errors.New("process not started")
	}
	signal := syscall.SIGKILL
	if graceful {
		signal = syscall.SIGTERM
	}
	return syscall.Kill(-cmd.Process.Pid, signal)
}

func releaseCommandTree(*exec.Cmd) {}
