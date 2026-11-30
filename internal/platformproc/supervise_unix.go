//go:build unix

package platformproc

import (
	"os/exec"
	"sync"
	"syscall"
)

type platform struct{}

var (
	mu   sync.Mutex
	cmds = map[*exec.Cmd]struct{}{}
)

func (platform) Configure(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Setpgid = true
	prepare(cmd)
	mu.Lock()
	cmds[cmd] = struct{}{}
	mu.Unlock()
	cmd.Cancel = func() error { return platform{}.Cancel(cmd) }
}

func (platform) Bind(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil || !marked(cmd) {
		return ErrNotOwned
	}
	return nil
}

func (platform) Owned(cmd *exec.Cmd) bool {
	if cmd == nil || cmd.Process == nil || !marked(cmd) {
		return false
	}
	pgid, err := syscall.Getpgid(cmd.Process.Pid)
	return err == nil && pgid == cmd.Process.Pid
}

func (platform) Cancel(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil || !take(cmd) {
		return ErrNotOwned
	}
	// Group signal matches the previous CLI driver: descendants stay in the
	// group created by Setpgid unless the program itself leaves it.
	return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
}

func marked(cmd *exec.Cmd) bool {
	mu.Lock()
	defer mu.Unlock()
	_, ok := cmds[cmd]
	return ok
}

func take(cmd *exec.Cmd) bool {
	mu.Lock()
	defer mu.Unlock()
	if _, ok := cmds[cmd]; !ok {
		return false
	}
	delete(cmds, cmd)
	return true
}

func release(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	mu.Lock()
	delete(cmds, cmd)
	mu.Unlock()
}
