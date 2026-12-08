package desktop

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"scistation.local/desktop/internal/platformfs"
	"scistation.local/desktop/internal/workspace"
)

// A local immutable port reservation keeps WebKit's origin and local storage
// attached to one canonical root across switches and relaunches. No process
// can acquire a port previously assigned to another root through the chooser.
type desktopRoots struct{ dir string }

func (r desktopRoots) reserve(binding rootBinding, requested int) (int, error) {
	if err := workspace.ManagedMkdirAll(r.dir, 0700); err != nil {
		return 0, err
	}
	lock, err := workspace.ManagedOpenFile(filepath.Join(r.dir, ".ports.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return 0, err
	}
	defer lock.Close()
	if err = platformfs.Lock(lock, true, false); err != nil {
		return 0, err
	}
	key := binding.ID + "\n"
	if requested == 0 {
		if reserved, err := r.reservedPort(binding.ID); err != nil || reserved != 0 {
			return reserved, err
		}
	}
	// Ring selection is deterministic. The small ticket files resolve collisions
	// and remain reserved even while a volume is unmounted.
	start := int(sha256.Sum256([]byte(binding.ID))[0]) * 128
	for i := -1; i < 32768; i++ {
		port := requested
		if port == 0 {
			if i < 0 {
				port = 18765
			} else {
				port = 20000 + (start+i)%32768
			}
		}
		file := filepath.Join(r.dir, fmt.Sprintf("port-%d", port))
		occupied, err := workspace.ManagedReadFile(file)
		if err == nil {
			if string(occupied) == key {
				return port, nil
			}
			if requested != 0 {
				return 0, fmt.Errorf("端口 %d 已属于另一个工作区", port)
			}
			continue
		}
		if !os.IsNotExist(err) {
			return 0, err
		}
		if requested == 0 {
			// A prototype or unrelated application may already own the default
			// address. Reserve a fresh origin only if it is currently usable.
			probe, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", port))
			if errors.Is(err, syscall.EADDRINUSE) {
				continue
			}
			if err != nil {
				return 0, err
			}
			defer probe.Close()
		}
		if err := atomicFile(file, []byte(key)); err != nil {
			return 0, err
		}
		return port, nil
	}
	return 0, errors.New("没有可用的工作区端口")
}

func (r desktopRoots) reservedPort(identity string) (int, error) {
	entries, err := workspace.ManagedReadDir(r.dir)
	if err != nil {
		return 0, err
	}
	for _, entry := range entries {
		raw, ok := strings.CutPrefix(entry.Name(), "port-")
		if !ok || !entry.Type().IsRegular() {
			continue
		}
		port, err := strconv.Atoi(raw)
		if err != nil || port < 1 || port > 65535 {
			continue
		}
		data, err := workspace.ManagedReadFile(filepath.Join(r.dir, entry.Name()))
		if err != nil {
			return 0, err
		}
		if string(data) == identity+"\n" {
			return port, nil
		}
	}
	return 0, nil
}
