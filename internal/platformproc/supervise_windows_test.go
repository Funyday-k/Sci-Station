package platformproc

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

const jobFixtureMode = "SCI_STATION_TEST_JOB_FIXTURE"

func TestJobProcessFixture(t *testing.T) {
	switch os.Getenv(jobFixtureMode) {
	case "leader":
		child := exec.Command(os.Args[0], "-test.run=^TestJobProcessFixture$")
		child.Env = append(os.Environ(), jobFixtureMode+"=child")
		if err := child.Start(); err != nil {
			t.Fatal(err)
		}
		pidFile := os.Getenv("SCI_STATION_TEST_JOB_PID")
		if err := os.WriteFile(pidFile+".pending", []byte(strconv.Itoa(child.Process.Pid)), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(pidFile+".pending", pidFile); err != nil {
			t.Fatal(err)
		}
	case "child":
		time.Sleep(30 * time.Second)
	}
}

func TestWaitReleasesJobAndStopsEarlyDescendant(t *testing.T) {
	pidFile := filepath.Join(t.TempDir(), "child-pid")
	cmd := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^TestJobProcessFixture$")
	cmd.Env = append(os.Environ(), jobFixtureMode+"=leader", "SCI_STATION_TEST_JOB_PID="+pidFile)
	if err := Start(cmd); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = Cancel(cmd); _ = Wait(cmd) })
	var child windows.Handle
	deadline := time.Now().Add(3 * time.Second)
	for {
		data, err := os.ReadFile(pidFile)
		if err == nil && len(data) > 0 {
			pid, err := strconv.ParseUint(string(data), 10, 32)
			if err != nil {
				t.Fatal(err)
			}
			child, err = windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_TERMINATE, false, uint32(pid))
			if err != nil {
				t.Fatal(err)
			}
			break
		}
		// The runner can briefly hold the newly renamed PID file open.
		// Treat a sharing violation like a not-yet-published PID, but
		// still fail on unexpected errors or after the existing deadline.
		if err != nil && !errors.Is(err, os.ErrNotExist) && !errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
			t.Fatalf("read fixture child PID: %v", err)
		}
		if time.Now().After(deadline) {
			t.Fatalf("fixture did not publish its child PID: %v", err)
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Cleanup(func() {
		_ = windows.TerminateProcess(child, 1)
		_ = windows.CloseHandle(child)
	})
	if err := Wait(cmd); err != nil {
		t.Fatal(err)
	}
	if status, err := windows.WaitForSingleObject(child, 2000); err != nil || status != windows.WAIT_OBJECT_0 {
		t.Fatalf("descendant survived the leader's exit: status %d, %v", status, err)
	}
	if _, found := lookup(cmd); found {
		t.Fatal("Wait retained a process mapping")
	}
}

func TestConfigureSetsCreateNoWindow(t *testing.T) {
	cmd := exec.Command("cmd.exe", "/c", "exit 0")
	configure(cmd)
	if cmd.SysProcAttr == nil {
		t.Fatal("configure left SysProcAttr nil")
	}
	want := uint32(windows.CREATE_NEW_PROCESS_GROUP | windows.CREATE_SUSPENDED | windows.CREATE_NO_WINDOW)
	if cmd.SysProcAttr.CreationFlags&want != want {
		t.Fatalf("CreationFlags = 0x%x, want bits 0x%x", cmd.SysProcAttr.CreationFlags, want)
	}
}

func TestSessionEnvIncludesWindowsRuntimeVarsAndDropsSecrets(t *testing.T) {
	t.Setenv("APPDATA", `C:\Users\fixture\AppData\Roaming`)
	t.Setenv("LOCALAPPDATA", `C:\Users\fixture\AppData\Local`)
	t.Setenv("COMSPEC", `C:\Windows\System32\cmd.exe`)
	t.Setenv("PATHEXT", `.COM;.EXE;.BAT;.CMD`)
	t.Setenv("OPENAI_API_KEY", "sk-fixture-secret-should-not-leak")
	env := SessionEnv()
	seen := map[string]bool{}
	for _, entry := range env {
		if entry == "OPENAI_API_KEY=sk-fixture-secret-should-not-leak" {
			t.Fatalf("secret leaked into SessionEnv: %s", entry)
		}
		seen[entry] = true
	}
	for _, want := range []string{
		`APPDATA=C:\Users\fixture\AppData\Roaming`,
		`LOCALAPPDATA=C:\Users\fixture\AppData\Local`,
		`COMSPEC=C:\Windows\System32\cmd.exe`,
		`PATHEXT=.COM;.EXE;.BAT;.CMD`,
	} {
		if !seen[want] {
			t.Fatalf("SessionEnv missing %q: %v", want, env)
		}
	}
}

func TestToolPathForResolvesConstrainedNodeRuntime(t *testing.T) {
	untrusted := filepath.Join(t.TempDir(), "untrusted-bin")
	if err := os.MkdirAll(untrusted, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(untrusted, "node.exe"), []byte("MZ"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", untrusted)

	// Native executables keep the minimal system-only ToolPath.
	if got := ToolPathFor(`C:\Users\fixture\.local\bin\claude.exe`); got != ToolPath() {
		t.Fatalf("native .exe ToolPathFor = %q, want %q", got, ToolPath())
	}

	// npm .cmd shims include verified Node directories from fixed roots, never arbitrary PATH.
	fakeNodeDir := filepath.Join(t.TempDir(), "nodejs")
	if err := os.MkdirAll(fakeNodeDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(fakeNodeDir, "node.exe"), []byte("MZ"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NVM_SYMLINK", fakeNodeDir)
	got := ToolPathFor(`C:\Users\fixture\AppData\Roaming\npm\codex.cmd`)
	dirs := filepath.SplitList(got)
	foundNode := false
	for _, d := range dirs {
		if filepath.Clean(d) == filepath.Clean(untrusted) {
			t.Fatalf("ToolPathFor leaked arbitrary inherited PATH entry: %q", got)
		}
		if filepath.Clean(d) == filepath.Clean(fakeNodeDir) {
			foundNode = true
		}
	}
	if !foundNode {
		t.Fatalf("ToolPathFor missing verified Node runtime dir %q in %q", fakeNodeDir, got)
	}
}
