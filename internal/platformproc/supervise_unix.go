//go:build unix

package platformproc

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
)

type platformTree struct{}

func configure(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Setpgid = true
	cmd.SysProcAttr.Pgid = 0
}

func (*platformTree) attach(*os.Process) error { return nil }
func (*platformTree) close()                   {}

func (*platformTree) owns(process *os.Process) bool {
	pgid, err := syscall.Getpgid(process.Pid)
	return err == nil && pgid == process.Pid
}

func (*platformTree) stop(process *os.Process, graceful bool) error {
	signal := syscall.SIGKILL
	if graceful {
		signal = syscall.SIGTERM
	}
	if err := syscall.Kill(-process.Pid, signal); !errors.Is(err, syscall.ESRCH) {
		return err
	}
	return os.ErrProcessDone
}
