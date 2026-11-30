// Package platformproc starts and reaps supervised tools without changing their
// arguments, directory, environment or streams. Use Start and Wait together
// with commands created by exec.CommandContext. Run combines those operations.
package platformproc

import (
	"errors"
	"os"
	"os/exec"
	"sync"
	"time"
)

var ErrNotOwned = errors.New("cli process is not owned by this session")

type processTree struct {
	mu      sync.Mutex
	process *os.Process
	waiting bool
	stopped bool
	platformTree
}

var processes sync.Map

func lookup(cmd *exec.Cmd) (*processTree, bool) {
	value, ok := processes.Load(cmd)
	if !ok {
		return nil, false
	}
	return value.(*processTree), true
}

// Start sets up process supervision before the command can run.
func Start(cmd *exec.Cmd) error {
	if cmd == nil {
		return ErrNotOwned
	}
	tree := new(processTree)
	if _, exists := processes.LoadOrStore(cmd, tree); exists {
		return ErrNotOwned
	}
	if cmd.Process != nil {
		processes.Delete(cmd)
		return ErrNotOwned
	}
	configure(cmd)
	cmd.Cancel = func() error { return Cancel(cmd) }
	if cmd.WaitDelay == 0 {
		cmd.WaitDelay = time.Second
	}
	if err := cmd.Start(); err != nil {
		processes.Delete(cmd)
		return err
	}

	tree.mu.Lock()
	tree.process = cmd.Process
	var err error
	if tree.stopped {
		// exec can cancel between Start and attachment.
		_ = tree.stop(cmd.Process, false)
		err = ErrNotOwned
	} else {
		err = tree.attach(cmd.Process)
	}
	tree.mu.Unlock()
	if err != nil {
		_ = cmd.Process.Kill()
		_ = Wait(cmd)
	}
	return err
}

// Owned reports whether the command is still under this controller.
func Owned(cmd *exec.Cmd) bool {
	tree, ok := lookup(cmd)
	if !ok {
		return false
	}
	tree.mu.Lock()
	defer tree.mu.Unlock()
	return tree.process != nil && !tree.stopped && tree.owns(tree.process)
}

// Stop requests graceful Unix group shutdown. Windows stops the owned job.
func Stop(cmd *exec.Cmd) error { return signalTree(cmd, true) }

// Cancel forcibly stops the owned tree.
func Cancel(cmd *exec.Cmd) error { return signalTree(cmd, false) }

func signalTree(cmd *exec.Cmd, graceful bool) error {
	tree, ok := lookup(cmd)
	if !ok {
		return ErrNotOwned
	}
	tree.mu.Lock()
	defer tree.mu.Unlock()
	if tree.stopped {
		return ErrNotOwned
	}
	if !graceful {
		tree.stopped = true
	}
	if tree.process == nil {
		return nil // Start observes a pending cancellation before attachment.
	}
	return tree.stop(tree.process, graceful)
}

// Wait reaps the command and releases its supervision resources. Run or Wait
// is required even after cancellation.
func Wait(cmd *exec.Cmd) error {
	tree, ok := lookup(cmd)
	if !ok {
		return ErrNotOwned
	}
	tree.mu.Lock()
	if tree.waiting || tree.process == nil {
		tree.mu.Unlock()
		return ErrNotOwned
	}
	tree.waiting = true
	process := tree.process
	tree.mu.Unlock()

	// Stop lingering descendants before exec waits on inherited pipes. Unix
	// must do this before reaping the leader, while its group ID cannot be reused.
	exited := waitForLeader(process)
	tree.mu.Lock()
	tree.stopped = true
	if exited {
		_ = tree.stop(process, false)
	}
	tree.mu.Unlock()

	err := cmd.Wait()
	tree.mu.Lock()
	tree.close()
	tree.mu.Unlock()
	processes.Delete(cmd)
	return err
}

func Run(cmd *exec.Cmd) error {
	if err := Start(cmd); err != nil {
		return err
	}
	return Wait(cmd)
}
