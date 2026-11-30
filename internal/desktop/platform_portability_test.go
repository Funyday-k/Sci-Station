package desktop

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"scistation.local/desktop/internal/platformfs"
)

func TestFolderIdentityStable(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, rootMarker), []byte(rootFormat), 0600); err != nil {
		t.Fatal(err)
	}
	first, err := folderIdentity(dir)
	if err != nil {
		t.Fatal(err)
	}
	second, err := folderIdentity(dir)
	if err != nil {
		t.Fatal(err)
	}
	if first.Device != second.Device || first.Directory == 0 || first.Directory != second.Directory || first.Marker == 0 || first.Marker != second.Marker {
		t.Fatalf("identity changed: %+v %+v", first, second)
	}
}

func TestFolderIdentityRejectsSymlink(t *testing.T) {
	parent := t.TempDir()
	real := filepath.Join(parent, "real")
	if err := os.Mkdir(real, 0700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(parent, "link")
	if err := os.Symlink(real, link); err != nil {
		t.Skip(err)
	}
	if _, err := folderIdentity(link); !errors.Is(err, os.ErrPermission) {
		t.Fatal(err)
	}
}

func TestLockFileBusyIsClosed(t *testing.T) {
	path := filepath.Join(t.TempDir(), "lock")
	first, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	if err := platformfs.Lock(first, true, true); err != nil {
		t.Fatal(err)
	}
	second, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	err = platformfs.Lock(second, true, true)
	if !errors.Is(err, platformfs.ErrLockBusy) {
		t.Fatalf("busy lock = %v", err)
	}
	if runtime.GOOS != "windows" && !errors.Is(err, syscall.EWOULDBLOCK) && !errors.Is(err, syscall.EAGAIN) {
		t.Fatalf("busy lock lost the historical errno: %v", err)
	}
	if err := platformfs.Unlock(first); err != nil {
		t.Fatal(err)
	}
	if err := platformfs.Lock(second, true, true); err != nil {
		t.Fatal(err)
	}
}

func TestOpenRootFileDoesNotFollowFinalSymlink(t *testing.T) {
	parent := t.TempDir()
	if err := os.WriteFile(filepath.Join(parent, "target"), []byte("secret"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("target", filepath.Join(parent, "link")); err != nil {
		t.Skip(err)
	}
	root, err := os.OpenRoot(parent)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	if file, err := platformfs.OpenFile(root, "link", os.O_RDONLY, 0); err == nil {
		file.Close()
		t.Fatal("followed a final symlink")
	}
	file, err := platformfs.OpenFile(root, "target", os.O_RDONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	data, err := io.ReadAll(file)
	if err != nil || string(data) != "secret" {
		t.Fatalf("read = %q, %v", data, err)
	}
	if _, err := platformfs.OpenFile(root, filepath.Join("..", "outside"), os.O_RDONLY, 0); err == nil {
		t.Fatal("opened a path outside the final component")
	}
}

func TestRenameRootExclusiveDoesNotReplace(t *testing.T) {
	parent := t.TempDir()
	if err := os.Mkdir(filepath.Join(parent, "from"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(parent, "to"), 0700); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(parent)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	dir, err := root.Open(".")
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	if err := platformfs.RenameNoReplace(dir, "from", "to"); err == nil {
		t.Fatal("rename replaced an existing directory")
	}
	if _, err := os.Stat(filepath.Join(parent, "from")); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(parent, "to")); err != nil {
		t.Fatal(err)
	}
	if err := platformfs.RenameNoReplace(dir, "from", "to"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(parent, "from")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(parent, "to")); err != nil {
		t.Fatal(err)
	}
}

func TestCommandTreeCancelStopsDescendant(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("process-group listing is covered by the Unix implementation")
	}
	shell, err := exec.LookPath("sh")
	if err != nil {
		t.Skip(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cmd := exec.CommandContext(ctx, shell, "-c", "sleep 30 & wait")
	if err := prepareCommandTree(cmd); err != nil {
		t.Fatal(err)
	}
	defer releaseCommandTree(cmd)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	if err := bindCommandTree(cmd); err != nil {
		_ = cmd.Wait()
		t.Fatal(err)
	}
	group := strconv.Itoa(cmd.Process.Pid)
	cancel()
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("child survived cancellation")
	}
	deadline := time.Now().Add(500 * time.Millisecond)
	for {
		out, err := exec.Command("ps", "-ax", "-o", "pgid=,command=").Output()
		if err != nil {
			t.Fatal(err)
		}
		alive := ""
		for _, line := range strings.Split(string(out), "\n") {
			fields := strings.Fields(line)
			if len(fields) > 0 && fields[0] == group {
				alive = line
			}
		}
		if alive == "" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("process group %s survived cancellation: %s", group, alive)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestLabProcessEnvironmentDropsInheritedSecrets(t *testing.T) {
	t.Setenv("AWS_SECRET_ACCESS_KEY", "secret-value")
	dir := t.TempDir()
	env, err := labProcessEnvironment(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range env {
		if strings.Contains(item, "secret-value") || strings.HasPrefix(item, "AWS_") || (strings.HasPrefix(item, "HOME=") && !strings.HasSuffix(item, dir)) {
			t.Fatal(item)
		}
	}
}
