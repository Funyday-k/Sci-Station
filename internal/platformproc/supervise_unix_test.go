//go:build unix

package platformproc

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestSuperviseGroupAndLeaveUnconfiguredProcess(t *testing.T) {
	var child int
	dir := t.TempDir()
	pidFile := filepath.Join(dir, "child")
	script := "sleep 30 & echo $! > '" + strings.ReplaceAll(pidFile, "'", `'\''`) + "'\nwait\n"
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	cmd := exec.CommandContext(ctx, "/bin/sh", "-c", script)
	bystander := exec.Command("/bin/sleep", "30")
	if err := bystander.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if bystander.Process != nil {
			_ = bystander.Process.Kill()
			_, _ = bystander.Process.Wait()
		}
	})
	if err := Cancel(bystander); !errors.Is(err, ErrNotOwned) {
		t.Fatalf("unconfigured cancel: %v", err)
	}
	if err := syscall.Kill(bystander.Process.Pid, 0); err != nil {
		t.Fatal("unconfigured cancel signaled the process", err)
	}
	if Owned(bystander) {
		t.Fatal("unconfigured process reported as owned")
	}

	if err := Start(cmd); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if cmd.Process != nil {
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		}
		if child > 0 {
			_ = syscall.Kill(child, syscall.SIGKILL)
		}
	})
	if !Owned(cmd) {
		t.Fatal("supervised process is not owned")
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		raw, err := os.ReadFile(pidFile)
		if err == nil {
			child, err = strconv.Atoi(strings.TrimSpace(string(raw)))
			if err == nil && child > 0 {
				break
			}
		}
		if time.Now().After(deadline) {
			t.Fatal("child pid was not recorded", err)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := Cancel(cmd); err != nil {
		t.Fatal(err)
	}
	if Owned(cmd) {
		t.Fatal("cancelled process is still owned")
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("process group did not exit")
	}
	if err := syscall.Kill(child, 0); !errors.Is(err, syscall.ESRCH) {
		_ = syscall.Kill(child, syscall.SIGKILL)
		t.Fatalf("descendant survived cancel: %v", err)
	}
	if err := syscall.Kill(bystander.Process.Pid, 0); err != nil {
		t.Fatal("cancel reached an unconfigured process", err)
	}
	if err := Cancel(cmd); !errors.Is(err, ErrNotOwned) {
		t.Fatalf("second cancel: %v", err)
	}
}

func TestToolPathMatchesDarwinCLI(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip()
	}
	if ToolPath() != "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin" {
		t.Fatal(ToolPath())
	}
}
