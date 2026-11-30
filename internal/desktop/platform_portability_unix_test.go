//go:build unix

package desktop

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func TestFolderIdentityPreservesStatIdentity(t *testing.T) {
	dir := t.TempDir()
	marker := filepath.Join(dir, rootMarker)
	if err := os.WriteFile(marker, []byte(rootFormat), 0600); err != nil {
		t.Fatal(err)
	}
	got, err := folderIdentity(dir)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Lstat(dir)
	if err != nil {
		t.Fatal(err)
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		t.Fatal("directory stat is not a syscall identity")
	}
	if got.Device != uint64(stat.Dev) || got.Directory != uint64(stat.Ino) || got.Directory == 0 {
		t.Fatalf("directory identity changed: got device %d inode %d, stat device %d inode %d", got.Device, got.Directory, uint64(stat.Dev), uint64(stat.Ino))
	}
	markerInfo, err := os.Lstat(marker)
	if err != nil {
		t.Fatal(err)
	}
	markerStat, ok := markerInfo.Sys().(*syscall.Stat_t)
	if !ok || got.Marker != uint64(markerStat.Ino) || uint64(markerStat.Dev) != got.Device {
		t.Fatalf("marker identity changed: got %d, stat device %d inode %d", got.Marker, uint64(markerStat.Dev), uint64(markerStat.Ino))
	}
}
