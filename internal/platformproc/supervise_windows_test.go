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
		if err != nil && !errors.Is(err, os.ErrNotExist) || time.Now().After(deadline) {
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
