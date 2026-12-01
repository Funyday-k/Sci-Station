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
		_ = Cancel(cmd)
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
	go func() { done <- Wait(cmd) }()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("process group did not exit")
	}
	assertFixtureStopped(t, strconv.Itoa(child))
	if err := syscall.Kill(bystander.Process.Pid, 0); err != nil {
		t.Fatal("cancel reached an unconfigured process", err)
	}
	if err := Cancel(cmd); !errors.Is(err, ErrNotOwned) {
		t.Fatalf("second cancel: %v", err)
	}
	if _, found := lookup(cmd); found {
		t.Fatal("Wait retained a process mapping")
	}
}

func TestToolPathMatchesDarwinCLI(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip()
	}
	if ToolPath() != "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin" {
		t.Fatal(ToolPath())
	}
	if ToolPathFor("/usr/bin/true") != ToolPath() {
		t.Fatal(ToolPathFor("/usr/bin/true"))
	}
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	nvmBin := filepath.Join(home, ".nvm", "versions", "node", "v22.0.0", "bin")
	nvmScript := filepath.Join(home, ".nvm", "versions", "node", "v22.0.0", "lib", "node_modules", "@openai", "codex", "bin", "codex.js")
	if err := os.MkdirAll(filepath.Dir(nvmScript), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(nvmScript, []byte("#!/usr/bin/env node\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(nvmBin, 0700); err != nil {
		t.Fatal(err)
	}
	nvmLink := filepath.Join(nvmBin, "codex")
	if err := os.Symlink(nvmScript, nvmLink); err != nil {
		t.Fatal(err)
	}
	if got := ToolPathFor(nvmScript); got != nvmBin+":"+ToolPath() {
		t.Fatalf("ToolPathFor(nvm) = %q, want prefix %q", got, nvmBin)
	}
	if got := ToolPathFor(nvmLink); got != nvmBin+":"+ToolPath() {
		t.Fatalf("ToolPathFor(nvm symlink) = %q, want prefix %q", got, nvmBin)
	}
}

func TestWaitFinishesAStoppingGroup(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("non-reaping exit observation is available on Linux and macOS")
	}
	dir := t.TempDir()
	pidFile, stopped, ready := filepath.Join(dir, "pid"), filepath.Join(dir, "stopped"), filepath.Join(dir, "ready")
	const script = `
		trap 'echo handled > "$2"; exit 0' TERM
		(trap '' TERM; echo ready > "$3"; exec /bin/sleep 30) &
		echo $! > "$1"
		wait
	`
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/bin/sh", "-c", script, "fixture", pidFile, stopped, ready)
	if err := Start(cmd); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = Cancel(cmd); _ = Wait(cmd) })

	for {
		if info, err := os.Stat(pidFile); err == nil && info.Size() > 0 {
			if _, err := os.Stat(ready); err == nil {
				break
			}
		}
		if ctx.Err() != nil {
			t.Fatal("descendant did not start")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := Stop(cmd); err != nil {
		t.Fatal(err)
	}
	if err := Wait(cmd); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(stopped); err != nil {
		t.Fatalf("leader did not receive SIGTERM: %v", err)
	}
	raw, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatal(err)
	}
	assertFixtureStopped(t, strings.TrimSpace(string(raw)))
}

func assertFixtureStopped(t *testing.T, pid string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	for {
		state, err := exec.CommandContext(ctx, "/bin/ps", "-o", "stat=", "-p", pid).Output()
		if ctx.Err() != nil {
			t.Fatalf("descendant survived group shutdown: %q", state)
		}
		var exit *exec.ExitError
		if errors.As(err, &exit) && exit.ExitCode() == 1 || strings.HasPrefix(strings.TrimSpace(string(state)), "Z") {
			return
		}
		if err != nil {
			t.Fatal(err)
		}
		time.Sleep(10 * time.Millisecond)
	}
}
